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
