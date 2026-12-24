const {onCall,HttpsError}=require("firebase-functions/v2/https");
const {initializeApp}=require("firebase-admin/app");
const {getAuth}=require("firebase-admin/auth");
const {getFirestore,FieldValue}=require("firebase-admin/firestore");
initializeApp();
exports.createCustomer=onCall({region:"europe-west1"},async request=>{
 const db=getFirestore(),auth=getAuth(),uid=request.auth?.uid;
 if(!uid || !(await db.doc("admins/"+uid).get()).exists) throw new HttpsError("permission-denied","Acceso restringido");
 const {email,establishmentId}=request.data||{};
 if(typeof email!=="string"||email.length>254||!/^\S+@\S+\.\S+$/.test(email)||typeof establishmentId!=="string"||!/^[a-z0-9_-]{1,64}$/.test(establishmentId)) throw new HttpsError("invalid-argument","Datos inválidos");
 const store=db.doc("establishments/"+establishmentId);
 if(!(await store.get()).exists) throw new HttpsError("not-found","Establecimiento inexistente");
 let user;
 try { user=await auth.createUser({email:email.trim(),disabled:true}); }
 catch(e){if(e.code==="auth/email-already-exists")throw new HttpsError("already-exists","El correo ya está registrado");throw new HttpsError("internal","No se pudo crear el usuario");}
 try {
  await db.runTransaction(async tx=>{
   if(!(await tx.get(store)).exists)throw Error("Establecimiento inexistente");
   tx.create(db.doc("accounts/"+user.uid),{establishmentId,email:user.email});
   tx.create(db.collection("adminAudit").doc(),{action:"createCustomer",actor:uid,customerUid:user.uid,establishmentId,at:FieldValue.serverTimestamp()});
  });
  await auth.updateUser(user.uid,{disabled:false});
 }catch(e){try{await auth.updateUser(user.uid,{disabled:true})}catch(_){}throw new HttpsError("internal","Alta incompleta. Revisar cuenta deshabilitada antes de reintentar.");}
 return {uid:user.uid};
});

exports.registerTrial=onCall({region:"europe-west1"},async request=>{
 const uid=request.auth?.uid;
 if(!uid || request.auth.token.email_verified!==true)throw new HttpsError("failed-precondition","Verifica tu correo electrónico");
 const name=request.data?.name;
 if(typeof name!=="string"||name.trim().length<2||name.trim().length>100)throw new HttpsError("invalid-argument","Nombre de establecimiento inválido");
 const db=getFirestore(),id="trial_"+uid,account=db.doc("accounts/"+uid),trial=db.doc("trialClaims/"+uid),store=db.doc("establishments/"+id);
 const {Timestamp}=require("firebase-admin/firestore");
 return db.runTransaction(async tx=>{
  const [a,t,s]=await Promise.all([tx.get(account),tx.get(trial),tx.get(store)]);
  if(a.exists)return {establishmentId:a.data().establishmentId};
  if(t.exists||s.exists)throw new HttpsError("already-exists","Prueba ya utilizada");
  const now=Date.now();
  tx.create(store,{name:name.trim(),ownerUid:uid,active:true,license:"trial",startsAt:Timestamp.fromMillis(now),expiresAt:Timestamp.fromMillis(now+30*86400000)});
  tx.create(account,{establishmentId:id,email:request.auth.token.email});
  tx.create(trial,{establishmentId:id,createdAt:FieldValue.serverTimestamp()});
  return {establishmentId:id};
 });
});

const {defineSecret,defineString}=require("firebase-functions/params");
const stripeTestKey=defineSecret("STRIPE_TEST_SECRET_KEY");
const billingReturnOrigin=defineString("BILLING_RETURN_ORIGIN");
exports.createTestCheckout=onCall({region:"europe-west1",secrets:[stripeTestKey]},async request=>{
 const uid=request.auth?.uid;
 if(!uid||request.auth.token.email_verified!==true)throw new HttpsError("permission-denied","Verifica tu cuenta");
 const plan=request.data?.plan;
 if(!["monthly","annual","launch"].includes(plan))throw new HttpsError("invalid-argument","Modalidad inválida");
 const db=getFirestore(),a=await db.doc("accounts/"+uid).get(),id=a.data()?.establishmentId;
 if(typeof id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw new HttpsError("failed-precondition","Almacén no asignado");
 const [store,pricing]=await Promise.all([db.doc("establishments/"+id).get(),db.doc("commercial/pricing").get()]);
 if(!store.exists||store.data().active!==true||store.data().ownerUid!==uid)throw new HttpsError("permission-denied","Solo el titular puede contratar");
 const promo=plan==="launch"?(await db.doc("stripeTestPromoClaims/"+uid).get()).data():null;
 if(plan==="launch"&&(!promo||promo.warehouseId!==id))throw new HttpsError("failed-precondition","Reserva promocional necesaria");
 const cents=promo?promo.monthlyCents:pricing.data()?.[plan==="monthly"?"monthlyCents":"annualCents"];
 if(!Number.isSafeInteger(cents)||cents<=0)throw new HttpsError("failed-precondition","Tarifa no configurada");
 const key=stripeTestKey.value();
 if(!key.startsWith("sk_test_"))throw new HttpsError("failed-precondition","Solo se permiten pagos de prueba");
 const origin=new URL(billingReturnOrigin.value());
 if(origin.protocol!=="https:"||origin.pathname!=="/"||origin.search||origin.hash)throw new HttpsError("failed-precondition","URL de retorno inválida");
 const stripe=require("stripe")(key);
 const lock=db.doc("stripeTestCheckoutLocks/"+id),billing=db.doc("stripeTestBilling/"+id);
 const attempt=await db.runTransaction(async tx=>{
  const [l,b]=await Promise.all([tx.get(lock),tx.get(billing)]);
  if(b.exists)throw new HttpsError("failed-precondition","Gestiona tu suscripción existente desde el portal");
  if(l.exists)throw new HttpsError("failed-precondition","Ya existe un intento de contratación; requiere revisión antes de repetir");
  const attemptId=db.collection("stripeTestCheckoutAttempts").doc().id;
  tx.create(lock,{attemptId,plan,createdAt:FieldValue.serverTimestamp()});
  return attemptId;
 });
 const coupon=promo?await stripe.coupons.create({amount_off:promo.monthlyCents-promo.promoCents,currency:"eur",duration:"repeating",duration_in_months:promo.months,name:"PAKAY lanzamiento (test)"},{idempotencyKey:"launch-coupon-"+attempt}):null;
 const session=await stripe.checkout.sessions.create({
  ...(coupon?{discounts:[{coupon:coupon.id}]}:{}),
  automatic_tax:{enabled:true},tax_id_collection:{enabled:true},billing_address_collection:"required",
  mode:"subscription",customer_email:request.auth.token.email,
  client_reference_id:id,metadata:{warehouseId:id,plan,environment:"test",ownerUid:uid},
  subscription_data:{metadata:{warehouseId:id,plan,environment:"test"}},
  line_items:[{quantity:1,price_data:{currency:"eur",tax_behavior:"exclusive",unit_amount:cents,recurring:{interval:plan==="annual"?"year":"month"},product_data:{name:"PAKAY "+(plan==="annual"?"anual":"mensual")+" (prueba técnica)"}}}],
  success_url:origin.origin+"/?checkout=test-success",cancel_url:origin.origin+"/?checkout=cancelled",expires_at:Math.floor(Date.now()/1000)+1800
 },{idempotencyKey:"checkout-"+attempt});
 await lock.update({sessionId:session.id});
 return {url:session.url,test:true};
});

const {onRequest}=require("firebase-functions/v2/https");
const stripeWebhookSecret=defineSecret("STRIPE_TEST_WEBHOOK_SECRET");
exports.stripeTestWebhook=onRequest({region:"europe-west1",secrets:[stripeTestKey,stripeWebhookSecret]},async(req,res)=>{
 if(req.method!=="POST")return res.status(405).send("Method not allowed");
 const key=stripeTestKey.value();
 if(!key.startsWith("sk_test_"))return res.status(503).send("Test mode required");
 const stripe=require("stripe")(key);
 let event;
 try{event=stripe.webhooks.constructEvent(req.rawBody,req.headers["stripe-signature"],stripeWebhookSecret.value());}
 catch(e){return res.status(400).send("Invalid signature");}
 if(event.livemode)return res.status(400).send("Test mode required");
 if(["customer.subscription.updated","customer.subscription.deleted","invoice.payment_failed"].includes(event.type)){
  try{
   const obj=event.data.object;
   const sid=event.type==="invoice.payment_failed"?(obj.parent?.subscription_details?.subscription||obj.subscription):obj.id;
   if(typeof sid!=="string")return res.status(200).send("Ignored");
   const sub=await stripe.subscriptions.retrieve(sid);
   const id=sub.metadata?.warehouseId;
   if(sub.livemode||sub.metadata?.environment!=="test"||typeof id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(id))return res.status(200).send("Ignored");
   const db=getFirestore(),billing=db.doc("stripeTestBilling/"+id),receipt=db.doc("stripeTestEvents/"+event.id);
   await db.runTransaction(async tx=>{
    const [b,e]=await Promise.all([tx.get(billing),tx.get(receipt)]);
    if(e.exists)return;
    if(!b.exists||b.data().subscriptionId!==sid)return;
    const previous=b.data().lastStatusEvent||0;
    if(event.created>=previous)tx.set(billing,{subscriptionStatus:sub.status,cancelAtPeriodEnd:sub.cancel_at_period_end===true,lastStatusEvent:event.created,updatedAt:FieldValue.serverTimestamp()},{merge:true});
    tx.create(receipt,{warehouseId:id,eventType:event.type,receivedAt:FieldValue.serverTimestamp()});
   });
   return res.status(200).send("Test subscription status recorded");
  }catch(e){console.error("Stripe status event failed",event.id,e.message);return res.status(500).send("Retry");}
 }
 if(event.type==="checkout.session.expired"){
  try{
   const session=event.data.object,id=session.metadata?.warehouseId;
   if(session.livemode||session.metadata?.environment!=="test"||typeof id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(id))return res.status(200).send("Ignored");
   const db=getFirestore(),lock=db.doc("stripeTestCheckoutLocks/"+id);
   await db.runTransaction(async tx=>{
    const l=await tx.get(lock);
    if(!l.exists||l.data().sessionId!==session.id)return;
    const uid=session.metadata?.ownerUid;
    if(session.metadata?.plan==="launch"&&typeof uid==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(uid)){
     const claim=db.doc("stripeTestPromoClaims/"+uid),counter=db.doc("stripeTestPromo/counter"),billing=db.doc("stripeTestBilling/"+id);
     const [c,n,b]=await Promise.all([tx.get(claim),tx.get(counter),tx.get(billing)]);
     if(c.exists&&c.data().warehouseId===id&&!b.exists){
      tx.delete(claim);tx.set(counter,{used:Math.max(0,(n.data()?.used??0)-1)},{merge:true});
     }
    }
    tx.delete(lock);
   });
   return res.status(200).send("Expired checkout released");
  }catch(e){console.error("Checkout expiry failed",event.id,e.message);return res.status(500).send("Retry");}
 }
 if(event.type!=="invoice.paid")return res.status(200).send("Ignored");
 try{
  const invoice=event.data.object;
  const subscriptionId=invoice.parent?.subscription_details?.subscription||invoice.subscription;
  if(typeof subscriptionId!=="string"||invoice.status!=="paid"||invoice.amount_paid<=0)return res.status(200).send("Ignored");
  const sub=await stripe.subscriptions.retrieve(subscriptionId);
  const id=sub.metadata?.warehouseId,plan=sub.metadata?.plan;
  if(sub.livemode||sub.metadata?.environment!=="test"||!["monthly","annual","launch"].includes(plan)||typeof id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(id))return res.status(200).send("Ignored");
  const line=invoice.lines.data.find(l=>l.parent?.subscription_item_details?.subscription===subscriptionId||l.subscription===subscriptionId);
  const end=line?.period?.end;
  if(!Number.isSafeInteger(end)||end<=0)throw Error("Missing paid period");
  const db=getFirestore(),store=db.doc("establishments/"+id),receipt=db.doc("stripeTestEvents/"+event.id),billing=db.doc("stripeTestBilling/"+id);
  const {Timestamp}=require("firebase-admin/firestore");
  await db.runTransaction(async tx=>{
   const [s,e,b]=await Promise.all([tx.get(store),tx.get(receipt),tx.get(billing)]);
   if(e.exists)return;
   if(!s.exists)throw Error("Unknown warehouse");
   if(b.exists&&b.data().subscriptionId!==subscriptionId)throw Error("Duplicate subscription requires review");
   const previous=b.data()?.paidUntil?.toMillis()||0;
   tx.set(billing,{subscriptionId,plan,paidUntil:Timestamp.fromMillis(Math.max(previous,end*1000)),updatedAt:FieldValue.serverTimestamp()},{merge:true});
   tx.create(receipt,{warehouseId:id,invoiceId:invoice.id,receivedAt:FieldValue.serverTimestamp()});
  });
  return res.status(200).send("Test payment recorded");
 }catch(e){console.error("Stripe test event failed",event.id,e.message);return res.status(500).send("Retry");}
});

exports.createTestBillingPortal=onCall({region:"europe-west1",secrets:[stripeTestKey]},async request=>{
 const uid=request.auth?.uid;
 if(!uid||request.auth.token.email_verified!==true)throw new HttpsError("permission-denied","Verifica tu cuenta");
 const db=getFirestore(),account=await db.doc("accounts/"+uid).get(),id=account.data()?.establishmentId;
 if(typeof id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw new HttpsError("failed-precondition","Almacén no asignado");
 const [store,billing]=await Promise.all([db.doc("establishments/"+id).get(),db.doc("stripeTestBilling/"+id).get()]);
 if(!store.exists||store.data().ownerUid!==uid)throw new HttpsError("permission-denied","Solo el titular puede gestionar la suscripción");
 const sid=billing.data()?.subscriptionId;
 if(typeof sid!=="string")throw new HttpsError("failed-precondition","No hay suscripción de prueba");
 const key=stripeTestKey.value();
 if(!key.startsWith("sk_test_"))throw new HttpsError("failed-precondition","Solo modo de prueba");
 const origin=new URL(billingReturnOrigin.value());
 if(origin.protocol!=="https:"||origin.pathname!=="/"||origin.search||origin.hash)throw new HttpsError("failed-precondition","URL de retorno inválida");
 const stripe=require("stripe")(key),sub=await stripe.subscriptions.retrieve(sid);
 if(sub.livemode||sub.metadata?.warehouseId!==id||sub.metadata?.environment!=="test"||typeof sub.customer!=="string")throw new HttpsError("permission-denied","Suscripción no válida");
 const session=await stripe.billingPortal.sessions.create({customer:sub.customer,return_url:origin.origin+"/?billing=returned"});
 return {url:session.url,test:true};
});

 // Permanent test claims; no discount is applied until checkout integration is complete.
exports.reserveTestLaunchOffer=onCall({region:"europe-west1"},async request=>{
 const uid=request.auth?.uid;
 if(!uid||request.auth.token.email_verified!==true)throw new HttpsError("permission-denied","Verifica tu cuenta");
 const db=getFirestore(),account=db.doc("accounts/"+uid),claim=db.doc("stripeTestPromoClaims/"+uid),counter=db.doc("stripeTestPromo/counter"),pricing=db.doc("commercial/pricing");
 return db.runTransaction(async tx=>{
  const [a,c,n,p]=await Promise.all([tx.get(account),tx.get(claim),tx.get(counter),tx.get(pricing)]);
  const id=a.data()?.establishmentId;
  if(typeof id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw new HttpsError("failed-precondition","Almacén no asignado");
  const [store,billing]=await Promise.all([tx.get(db.doc("establishments/"+id)),tx.get(db.doc("stripeTestBilling/"+id))]);
  if(!store.exists||store.data().ownerUid!==uid||store.data().active!==true)throw new HttpsError("permission-denied","Solo el titular");
  if(c.exists)return { ...c.data(),test:true };
  if(billing.exists)throw new HttpsError("failed-precondition","Ya existe una suscripción");
  const cfg=p.data(),used=n.data()?.used??0;
  if(!cfg?.promoEnabled||!Number.isSafeInteger(cfg.promoLimit)||!Number.isSafeInteger(cfg.promoCents)||!Number.isSafeInteger(cfg.monthlyCents)||!Number.isSafeInteger(cfg.promoMonths)||cfg.promoMonths<1||cfg.promoCents<=0||cfg.promoCents>=cfg.monthlyCents||!Number.isSafeInteger(used)||used<0||used>=cfg.promoLimit)throw new HttpsError("failed-precondition","Promoción no disponible");
  const data={warehouseId:id,position:used+1,promoCents:cfg.promoCents,monthlyCents:cfg.monthlyCents,months:cfg.promoMonths};
  tx.create(claim,data);tx.set(counter,{used:used+1},{merge:true});
  return {...data,test:true};
 });
});
