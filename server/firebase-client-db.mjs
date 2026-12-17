import {
  collection, deleteDoc, doc, onSnapshot, query, runTransaction, updateDoc, where,
} from 'firebase/firestore';

class Reference {
  constructor(ref) { this.ref = ref; this.id = ref.id; this.path = ref.path; }
  collection(name) { return new Collection(collection(this.ref, name)); }
  update(value) { return updateDoc(this.ref, value); }
  delete() { return deleteDoc(this.ref); }
  onSnapshot(next, error) { return onSnapshot(this.ref, next, error); }
}

class Collection {
  constructor(ref) { this.ref = ref; }
  doc(id) { return new Reference(id ? doc(this.ref, id) : doc(this.ref)); }
  onSnapshot(next, error) {
    return onSnapshot(this.ref, (snapshot) => next({ docs: snapshot.docs.map((entry) => ({ id: entry.id, data: () => entry.data() })) }), error);
  }
  where(field, operator, value) {
    const ref = query(this.ref, where(field, operator, value));
    return {
      onSnapshot(next, error) {
        return onSnapshot(ref, (snapshot) => next({
          docChanges: () => snapshot.docChanges().map((change) => ({
            ...change, doc: { ref: new Reference(change.doc.ref) },
          })),
        }), error);
      },
    };
  }
}

export class FirebaseClientDb {
  constructor(db) { this.db = db; }
  collection(name) { return new Collection(collection(this.db, name)); }
  runTransaction(action) {
    return runTransaction(this.db, (transaction) => action({
      get: (ref) => transaction.get(ref.ref),
      set: (ref, value) => transaction.set(ref.ref, value),
      update: (ref, value) => transaction.update(ref.ref, value),
      delete: (ref) => transaction.delete(ref.ref),
    }));
  }
}
