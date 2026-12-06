rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // ---------- helpers ----------
    function signedIn() { return request.auth != null; }
    function claimPath() { return /databases/$(database)/documents/claims/$(request.auth.uid); }
    function memberPath(ownerUid, memberId) {
      return /databases/$(database)/documents/owners/$(ownerUid)/apps/ironbook/members/$(memberId);
    }
    // A member is valid only while their claim matches the member's CURRENT PIN.
    // Resetting the PIN (or deleting the member) instantly cuts off old devices.
    function isActiveMember(ownerUid) {
      return signedIn()
        && exists(claimPath())
        && get(claimPath()).data.ownerUid == ownerUid
        && exists(memberPath(ownerUid, string(get(claimPath()).data.memberId)))
        && get(memberPath(ownerUid, string(get(claimPath()).data.memberId))).data.pin == get(claimPath()).data.pin;
    }

    // ---------- OWNER: full access to their own data only ----------
    match /owners/{ownerUid}/{document=**} {
      allow read, write: if signedIn() && request.auth.uid == ownerUid;
    }

    // ---------- MEMBER: read own member record ----------
    match /owners/{ownerUid}/apps/ironbook/members/{memberId} {
      allow get: if isActiveMember(ownerUid)
        && string(get(claimPath()).data.memberId) == memberId;
    }

    // ---------- MEMBER: check in / check out (own records only) ----------
    match /owners/{ownerUid}/apps/ironbook/checkins/{checkinId} {
      allow get: if isActiveMember(ownerUid)
        && checkinId.split('_')[0] == string(get(claimPath()).data.memberId);

      allow create: if isActiveMember(ownerUid)
        && checkinId.split('_')[0] == string(get(claimPath()).data.memberId)
        && request.resource.data.keys().hasOnly(['id','memberId','date','time','checkInAt','checkOutAt','source'])
        && request.resource.data.memberId == get(claimPath()).data.memberId
        && request.resource.data.checkInAt == request.time
        && request.resource.data.checkOutAt == null
        && request.resource.data.source == 'member';

      allow update: if isActiveMember(ownerUid)
        && checkinId.split('_')[0] == string(get(claimPath()).data.memberId)
        && resource.data.memberId == get(claimPath()).data.memberId
        && resource.data.checkOutAt == null
        && request.resource.data.checkOutAt == request.time
        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['checkOutAt']);
    }

    // ---------- MEMBER: own workout schedule + goal ----------
    match /owners/{ownerUid}/apps/ironbook/memberPrefs/{memberId} {
      allow get: if isActiveMember(ownerUid)
        && string(get(claimPath()).data.memberId) == memberId;
      allow create, update: if isActiveMember(ownerUid)
        && string(get(claimPath()).data.memberId) == memberId
        && request.resource.data.keys().hasOnly(['memberId','schedule','goal'])
        && request.resource.data.memberId == get(claimPath()).data.memberId
        && request.resource.data.schedule is map
        && request.resource.data.goal is string
        && request.resource.data.goal.size() < 40;
    }

    // ---------- GYM CODES: public lookup of code -> owner ----------
    match /gyms/{code} {
      allow get: if true;
      allow list: if false;
      allow create: if signedIn()
        && request.resource.data.ownerUid == request.auth.uid
        && request.resource.data.keys().hasOnly(['ownerUid','gymName','createdAt']);
      allow update: if signedIn()
        && resource.data.ownerUid == request.auth.uid
        && request.resource.data.ownerUid == request.auth.uid
        && request.resource.data.keys().hasOnly(['ownerUid','gymName','createdAt']);
      allow delete: if false;
    }

    // ---------- CLAIMS: a member device proves Member ID + PIN ----------
    match /claims/{uid} {
      allow get, delete: if signedIn() && request.auth.uid == uid;
      allow list: if false;
      allow create, update: if signedIn() && request.auth.uid == uid
        && request.resource.data.keys().hasOnly(['ownerUid','memberId','pin'])
        && request.resource.data.ownerUid is string
        && request.resource.data.memberId is int
        && request.resource.data.pin is string
        && exists(memberPath(request.resource.data.ownerUid, string(request.resource.data.memberId)))
        && get(memberPath(request.resource.data.ownerUid, string(request.resource.data.memberId))).data.pin == request.resource.data.pin;
    }
  }
}
