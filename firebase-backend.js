import {initializeApp} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {getAuth,setPersistence,browserLocalPersistence,createUserWithEmailAndPassword,signInWithEmailAndPassword,signInWithPopup,GoogleAuthProvider,signOut,updateProfile} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {getFirestore,collection,doc,getDocs,getDoc,setDoc,updateDoc,deleteDoc,runTransaction,writeBatch,addDoc,serverTimestamp} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
const app=initializeApp({"apiKey": "AIzaSyAsMliQuvAnF9MRUbfl5B1K207ys4NpYw0", "authDomain": "ironbook-41fb6.firebaseapp.com", "projectId": "ironbook-41fb6", "storageBucket": "ironbook-41fb6.firebasestorage.app", "messagingSenderId": "110718000745", "appId": "1:110718000745:web:83e9759ff1e78870008cf8"}),auth=getAuth(app),db=getFirestore(app),appId="ironbook";
await setPersistence(auth,browserLocalPersistence);
const allowed=new Set(appId==='ironbook'?['members','plans','payments','checkins','settings']:['students','batches','payments','attendance','settings']);
const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
const ref=(c,id)=>{if(!auth.currentUser)throw Error('Please log in first.');return doc(db,'owners',auth.currentUser.uid,'apps',appId,c,String(id))};
const col=c=>collection(db,'owners',auth.currentUser.uid,'apps',appId,c);
const clean=x=>JSON.parse(JSON.stringify(x));
const response=x=>new Response(JSON.stringify(x),{status:200,headers:{'Content-Type':'application/json'}});
function money(x){const n=Number(x);if(!Number.isFinite(n)||n<0)throw Error('Enter a valid non-negative amount.');return n}
function addMonths(date,months){if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error('Invalid date.');const [y,m,d]=date.split('-').map(Number),v=new Date(y,m-1,d);const target=new Date(y,m-1+Number(months),1);target.setDate(Math.min(d,new Date(target.getFullYear(),target.getMonth()+1,0).getDate()));target.setDate(target.getDate()-1);return `${target.getFullYear()}-${String(target.getMonth()+1).padStart(2,'0')}-${String(target.getDate()).padStart(2,'0')}`}
async function nextId(tx,count=1){const r=ref('_meta','ids'),s=await tx.get(r),n=(s.exists()?s.data().next:1);return {r,n,next:n+count}}
async function ensureSettings(data={}){const r=ref('settings',1);await runTransaction(db,async tx=>{const s=await tx.get(r);if(!s.exists())tx.set(r,{id:1,[appId==='ironbook'?'gymName':'centreName']:data.orgName||'',ownerName:data.name||auth.currentUser.displayName||'',phone:data.phone||''})})}

/* ---------- Trial (14 days full access), Free plan limits, paid plans ---------- */
const FREE_MEMBERS=5, FREE_PLANS=2, TRIAL_DAYS=14, LAUNCH_MS=Date.parse('2026-12-07T00:00:00+05:30');
async function accessState(){
  const s=await getDoc(doc(db,'subscriptions',auth.currentUser.uid));
  const sub=s.exists()?s.data():{};
  const d=new Date(), today=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  if(sub.paidUntil&&sub.paidUntil>=today)return {state:'paid',sub,trialEnd:null};
  const start=Math.max(Date.parse(auth.currentUser.metadata?.creationTime||'')||0,LAUNCH_MS);
  const trialEnd=sub.trialEnds?Date.parse(sub.trialEnds):start+TRIAL_DAYS*864e5;
  return {state:Date.now()<trialEnd?'trial':'free',sub,trialEnd};
}
// Small owner record for your admin page: email, gym name, last seen (no member data)
async function touchOwner(){
  const u=auth.currentUser; if(!u)return;
  try{
    const st=await getDoc(ref('settings',1));
    await setDoc(doc(db,'ownersIndex',u.uid),{email:u.email||'',gymName:(st.exists()&&st.data().gymName)||'',createdAt:Date.parse(u.metadata?.creationTime||'')||0,lastSeen:Date.now()},{merge:true});
  }catch(e){ console.warn('Owner record skipped',e?.code||e); }
}
async function checkLimit(kind){
  const acc=await accessState();
  if(acc.state!=='free')return;
  const max=kind==='members'?FREE_MEMBERS:FREE_PLANS;
  const n=(await getDocs(col(kind))).size;
  if(n>=max)throw Error(`The free plan allows ${max} ${kind==='members'?'members':'plans'}. Subscribe to add more.`);
}
/* ---------- Member check-in support (PIN login) ---------- */
const randPin=()=>String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0');
const CODE_CHARS='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randCode=()=>Array.from(crypto.getRandomValues(new Uint8Array(6)),b=>CODE_CHARS[b%CODE_CHARS.length]).join('');
const tsMs=v=>v&&typeof v.toMillis==='function'?v.toMillis():(typeof v==='number'?v:null);
const two=n=>String(n).padStart(2,'0');
let gymPromise=null;
// Gives each owner a short public gym code (gyms/{code} -> ownerUid) used inside Member IDs.
function ensureGymCode(){
 if(appId!=='ironbook')return Promise.resolve(null);
 if(!gymPromise)gymPromise=(async()=>{
  const r=ref('settings',1),s=await getDoc(r);
  if(s.exists()&&s.data().gymCode)return s.data().gymCode;
  for(let i=0;i<8;i++){
   const code=randCode(),g=doc(db,'gyms',code);
   if((await getDoc(g)).exists())continue;
   await setDoc(g,{ownerUid:auth.currentUser.uid,gymName:(s.exists()&&s.data().gymName)||'',createdAt:Date.now()});
   await setDoc(r,{gymCode:code},{merge:true});
   return code;
  }
  throw Error('Could not create a gym code. Please try again.');
 })().finally(()=>{gymPromise=null});
 return gymPromise;
}
async function syncGymName(name){
 try{const s=await getDoc(ref('settings',1));const code=s.exists()&&s.data().gymCode;if(code)await updateDoc(doc(db,'gyms',code),{gymName:String(name||'')})}catch(e){console.warn('Gym name sync skipped',e?.code||e)}
}
function normCheckin(d){
 const ci=tsMs(d.checkInAt),co=tsMs(d.checkOutAt),o={...d};
 if(ci){const dt=new Date(ci);o.checkInAt=ci;o.date=`${dt.getFullYear()}-${two(dt.getMonth()+1)}-${two(dt.getDate())}`;o.time=`${two(dt.getHours())}:${two(dt.getMinutes())}`}
 o.checkOutAt=co||null;
 o.breakMs=Number(d.breakMs)||0;
 o.breakStart=tsMs(d.breakStart)||null;
 return o;
}
/* --------------------------------------------------------- */

async function memberAction(id,data){return runTransaction(db,async tx=>{
 const plan=await tx.get(ref('plans',data.planId));if(!plan.exists())throw Error('Create/select a plan first.');const p=plan.data();if(!Number.isInteger(Number(p.months))||Number(p.months)<1)throw Error('Plan months must be a positive integer.');
 let member,start=data.member?.startDate||today();
 if(id){const s=await tx.get(ref('members',id));if(!s.exists())throw Error('Member not found.');member=s.data();if(member.endDate>=today()){const d=new Date(member.endDate+'T12:00:00');d.setDate(d.getDate()+1);start=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}}
 const ids=await nextId(tx,id?1:2),memberId=id?Number(id):ids.n,paymentId=id?ids.n:ids.n+1;
 const changes={planId:Number(data.planId),startDate:start,endDate:addMonths(start,p.months)};
 const out={...(member||clean(data.member||{})),...changes,id:memberId};
 if(!out.pin)out.pin=randPin();
 tx.set(ids.r,{next:ids.next});tx.set(ref('members',memberId),out);
 const amount = money(data.amount);

if (amount > 0) {
  tx.set(ref('payments', paymentId), {
    id: paymentId,
    memberId,
    planId: Number(data.planId),
    amount,
    mode: data.mode || 'UPI',
    paidOn: today(),
    fromDate: start,
    toDate: changes.endDate,
    note: id ? 'Renewal' : 'Joining'
  });
}
 return out;
})}
async function request(method,path,data={}){
  await auth.authStateReady();
 if(path.startsWith('/api/auth/')){
  const action=path.split('/').pop();if(action==='logout'){await signOut(auth);return response({ok:true})}
  if(!['login','signup'].includes(action))throw Error('Unsupported auth operation.');
  if(String(data.email).startsWith('demo@'))throw Error('Shared demo accounts are disabled. Use your own test account.');
  let result;if(action==='signup'){result=await createUserWithEmailAndPassword(auth,String(data.email).trim(),data.password);if(data.name)await updateProfile(result.user,{displayName:data.name})}else result=await signInWithEmailAndPassword(auth,String(data.email).trim(),data.password);
  await ensureSettings(data);try{await ensureGymCode()}catch(e){console.warn('Gym code setup failed',e)}return response({token:await result.user.getIdToken(),user:{id:result.user.uid,name:result.user.displayName||'Owner',email:result.user.email}});
 }
 if(!auth.currentUser)throw Error('Please log in first.');
 if(path==='/api/subscription'&&method==='GET'){const acc=await accessState();await touchOwner();return response({sub:acc.sub,state:acc.state,trialEnd:acc.trialEnd,limits:{members:FREE_MEMBERS,plans:FREE_PLANS},email:auth.currentUser.email||''})}
 if(path==='/api/subscription/refund'&&method==='POST'){
  const reason=String(data.reason||'').trim().slice(0,500);
  await addDoc(collection(db,'refundRequests'),{ownerUid:auth.currentUser.uid,email:auth.currentUser.email||'',gymName:String(data.gymName||'').slice(0,60),reason,status:'pending',createdAt:serverTimestamp()});
  return response({ok:true});
 }
 if(path==='/api/subscription/request'&&method==='POST'){
  const prices={monthly:49,yearly:499};
  const plan=String(data.plan||'');
  if(!(plan in prices))throw Error('Choose a plan: monthly or yearly.');
  const paymentRef=String(data.paymentRef||'').trim();
  if(!/^[A-Za-z0-9_-]{4,60}$/.test(paymentRef))throw Error('Enter the payment ID or order ID from your Cashfree receipt.');
  await addDoc(collection(db,'subRequests'),{ownerUid:auth.currentUser.uid,email:auth.currentUser.email||'',gymName:String(data.gymName||'').slice(0,60),plan,amount:prices[plan],paymentRef,status:'pending',createdAt:serverTimestamp()});
  return response({ok:true});
 }
 const parts=path.split('/').filter(Boolean),c=parts[1],id=parts[2];if(parts[0]!=='api'||!allowed.has(c))throw Error('Unsupported data endpoint: '+path);
 if(appId==='ironbook'&&c==='members'&&id==='join'&&method==='POST'){await checkLimit('members');return response(await memberAction(null,data))}
 if(appId==='ironbook'&&c==='members'&&parts[3]==='renew'&&method==='POST')return response(await memberAction(id,data));
 if(appId==='kalvidesk'&&c==='attendance'&&id==='save'&&method==='POST'){
  if(!data.date||!Array.isArray(data.records)||data.records.length>450)throw Error('Invalid attendance data or batch too large.');
  const batch=writeBatch(db);for(const row of data.records){const key=`${data.batchId}_${data.date}_${row.studentId}`;batch.set(ref(c,key),{id:key,batchId:Number(data.batchId),date:data.date,studentId:Number(row.studentId),present:!!row.present})}await batch.commit();return response({ok:true});
 }
 if(method==='GET'){
  if(c==='settings'&&!id){try{await ensureGymCode()}catch(e){console.warn('Gym code setup failed',e)}}
  if(id){const s=await getDoc(ref(c,id));return response(s.exists()?(c==='checkins'?normCheckin(s.data()):s.data()):null)}
  const s=await getDocs(col(c));
  return response(s.docs.map(d=>c==='checkins'?normCheckin(d.data()):d.data()).sort((a,b)=>String(a.id).localeCompare(String(b.id),undefined,{numeric:true})))
 }
 if(method==='DELETE'){if(!id)throw Error('Missing record ID.');await deleteDoc(ref(c,id));return response({ok:true})}
 const value=clean(data);if('amount'in value)value.amount=money(value.amount);if('monthlyFee'in value)value.monthlyFee=money(value.monthlyFee);if('price'in value)value.price=money(value.price);
 if(c==='payments'&&!value.paidOn)value.paidOn=today();
 if(c==='checkins'&&method==='POST'){value.date=value.date||today();value.time=value.time||new Date().toTimeString().slice(0,5);value.checkInAt=Date.now();value.checkOutAt=null;value.source='owner'}
 if(['PATCH','PUT'].includes(method)){if(!id)throw Error('Missing record ID.');await updateDoc(ref(c,id),value);if(c==='settings'&&'gymName'in value)await syncGymName(value.gymName);return response({...value,id:Number(id)||id})}
 if(method==='POST'){
  if(c==='settings'){await setDoc(ref(c,1),{...value,id:1},{merge:true});if('gymName'in value)await syncGymName(value.gymName);return response({...value,id:1})}
  if(c==='plans')await checkLimit('plans');
  const out=await runTransaction(db,async tx=>{const ids=await nextId(tx),out={...value,id:ids.n};tx.set(ids.r,{next:ids.next});tx.set(ref(c,ids.n),out);return out});return response(out);
 }
 throw Error('Unsupported operation.');
}
window.IronFirebase = {
  async request(method, path, data = {}) {
    try {
      return await request(method, path, data);
    } catch (error) {
      console.error("IronBook request failed:", {
        path,
        code: error?.code,
        message: error?.message
      });

      // The existing login/signup screen expects JSON in error.message.
      if (path.startsWith("/api/auth/")) {
        const code = error?.code || "";
        let message = error?.message || "Authentication failed.";

        const messages = {
          "auth/email-already-in-use":
            "This email already has an account. Use Log in instead.",
          "auth/invalid-email":
            "Please enter a valid email address.",
          "auth/weak-password":
            "The password is too weak. Try a longer password.",
          "auth/invalid-credential":
            "The email or password is incorrect.",
          "auth/operation-not-allowed":
            "Email/password sign-in is not enabled for this Firebase project.",
          "auth/too-many-requests":
            "Too many attempts. Please wait before trying again.",
          "auth/network-request-failed":
            "A network error occurred. Check your connection."
        };

        message = messages[code] || message;

        throw new Error(
          JSON.stringify({
            message: code ? `${message} (${code})` : message
          })
        );
      }

      throw error;
    }
  }
};

/* ---------- Google sign-in for gym owners ---------- */
window.IronFirebase.loginWithGoogle = async function () {
  try {
    await auth.authStateReady();
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const result = await signInWithPopup(auth, provider);
    const u = result.user;
    await ensureSettings({ name: u.displayName || '', email: u.email });
    try { await ensureGymCode(); } catch (e) { console.warn('Gym code setup failed', e); }
    return { user: { id: u.uid, name: u.displayName || 'Owner', email: u.email } };
  } catch (error) {
    console.error('Google sign-in failed:', { code: error?.code, message: error?.message });
    const messages = {
      'auth/popup-closed-by-user': 'Sign-in was cancelled.',
      'auth/cancelled-popup-request': 'Sign-in was cancelled.',
      'auth/popup-blocked': 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.',
      'auth/unauthorized-domain': 'This website is not allowed for Google sign-in yet. Add the site address under Firebase Authentication > Settings > Authorized domains.',
      'auth/operation-not-allowed': 'Google sign-in is not turned on in Firebase yet.',
      'auth/network-request-failed': 'Network error. Check your connection and try again.'
    };
    throw new Error(messages[error?.code] || 'Google sign-in failed. Please try again.');
  }
};
