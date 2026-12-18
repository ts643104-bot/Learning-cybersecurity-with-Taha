import {
  addDoc, collection, doc, getDoc, increment, onSnapshot, query, runTransaction,
  serverTimestamp, setDoc, updateDoc
} from "firebase/firestore";
import { db, ADMIN_EMAIL } from "./firebase";
import { seedCourses, seedLabs, seedLessons } from "./seedData";

export const ETHICS_AGREEMENT_VERSION = "site-terms-v3";
export const ETHICS_AGREEMENT_TEXT = "أوافق على شروط استخدام المنصة وسياسة الخصوصية وقواعد السلامة. أقر إن المحتوى للتعليم والدفاع فقط، وإن التدريبات محاكاة، ومش هختبر أي نظام من غير إذن مكتوب ونطاق واضح، ومش هستخدم المعرفة للإضرار بحد أو لمخالفة القانون. تُستخدم بيانات حسابي لحفظ التقدم وطلبات الاشتراك، وقياس مدة النشاط التقريبية وآخر وقت ومسار استخدام داخل المنصة لتحسين متابعة التعلّم، ومش بنخزن كلمة مرور Google.";

export function watchAuth(callback) {
  return onSnapshot(collection(db, "courses"), (snapshot) => {
    const stored = new Map(snapshot.docs.map((item) => [item.id, item.data()]));
    callback(seedCourses.map((course) => {
      const savedCourse = stored.get(course.id) || {};
      return {
        ...course,
        ...savedCourse,
        priceEgp: savedCourse.pricingVersion === course.pricingVersion
          && Number.isFinite(savedCourse.priceEgp) && savedCourse.priceEgp > 0
          ? savedCourse.priceEgp
          : course.priceEgp
      };
    }));
  }, (error) => callback(seedCourses, error));
}

export function watchLessons(callback) {
  return onSnapshot(collection(db, "lessons"), (snapshot) => {
    const stored = new Map(snapshot.docs.map((item) => [item.id, { id: item.id, ...item.data() }]));
    callback(seedLessons.map((lesson) => ({ ...lesson, ...(stored.get(lesson.id) || {}) })));
  }, (error) => callback(seedLessons, error));
}

export function watchLabs(callback) {
  return onSnapshot(collection(db, "labs"), (snapshot) => {
    const stored = new Map(snapshot.docs.map((item) => [item.id, { id: item.id, ...item.data() }]));
    callback(seedLabs.map((lab) => ({ ...lab, ...(stored.get(lab.id) || {}) })));
  }, (error) => callback(seedLabs, error));
}

export function ensureUserProfile(user) {
  const ref = doc(db, "users", user.uid);
  return getDoc(ref).then((snapshot) => {
    if (!snapshot.exists()) {
      return setDoc(ref, {
        email: user.email || "",
        displayName: user.displayName || "",
        createdAt: serverTimestamp(),
        lessonProgress: {},
        labProgress: {},
        activitySeconds: 0,
        visitCount: 0,
        suspended: false
      });
    }
    return undefined;
  });
}

export function watchEthicsConsent(userId, callback, onError) {
  return onSnapshot(
    doc(db, "users", userId, "consents", ETHICS_AGREEMENT_VERSION),
    (snapshot) => callback(snapshot.exists() && snapshot.data().accepted === true),
    onError
  );
}

export async function saveEthicsConsent(userId) {
  const consentRef = doc(db, "users", userId, "consents", ETHICS_AGREEMENT_VERSION);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(consentRef);
    if (snapshot.exists()) {
      if (snapshot.data().accepted !== true) throw new Error("سجل الموافقة الحالي غير صالح.");
      return;
    }
    transaction.set(consentRef, {
      version: ETHICS_AGREEMENT_VERSION,
      agreementText: ETHICS_AGREEMENT_TEXT,
      accepted: true,
      termsAccepted: true,
      privacyAcknowledged: true,
      safetyRulesAccepted: true,
      acceptedAt: serverTimestamp()
    });
  });
}

export async function seedAcademyIfNeeded() {
  const writes = [
    ...seedCourses.map((item) => ["courses", item]),
    ...seedLessons.map((item) => ["lessons", item]),
    ...seedLabs.map((item) => ["labs", item])
  ];
  for (const [collectionName, item] of writes) {
    const ref = doc(db, collectionName, item.id);
    const current = await getDoc(ref);
    if (!current.exists()) {
      const { id, ...data } = item;
      await setDoc(ref, data);
    } else if (collectionName === "courses" && current.data().pricingVersion !== item.pricingVersion) {
      if (Number.isFinite(item.priceEgp) && item.priceEgp > 0) {
        await updateDoc(ref, { priceEgp: item.priceEgp, pricingVersion: item.pricingVersion });
      }
    } else if (collectionName === "lessons") {
      const saved = current.data();
      const additions = {};
      for (const field of ["chapters", "practice", "selfCheck"]) {
        if (item[field]?.length && !saved[field]?.length) additions[field] = item[field];
      }
      if (Object.keys(additions).length) await updateDoc(ref, additions);
    }
  }
}

export function getCouponDiscount(price, coupon) {
  const amount = Number(price);
  const value = Number(coupon?.value);
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(value) || value <= 0) return 0;
  const discount = coupon.type === "percent"
    ? Math.round((amount * value) / 100)
    : coupon.type === "fixed" ? value : 0;
  return discount > 0 && discount < amount ? discount : 0;
}

export async function getActiveCoupon(code) {
  const snapshot = await getDoc(doc(db, "coupons", code));
  if (!snapshot.exists() || snapshot.data().active !== true) throw new Error("كود الخصم مش موجود أو اتوقف.");
  return { id: snapshot.id, ...snapshot.data() };
}

export function createPaymentRequest(user, level, selectedLevels, senderInfo, referenceNote, coupon = null) {
  const baseAmount = Number(level.priceEgp);
  const discountAmount = coupon ? getCouponDiscount(baseAmount, coupon) : 0;
  if (coupon && discountAmount <= 0) throw new Error("الكوبون مش مناسب للسعر الحالي.");
  return addDoc(collection(db, "payments"), {
    userId: user.uid,
    userEmail: user.email || "",
    userName: user.displayName || "",
    levelId: level.id,
    selectedLevels,
    couponCode: coupon?.code || "",
    baseAmount,
    discountAmount,
    amount: baseAmount - discountAmount,
    senderInfo: senderInfo.trim(),
    referenceNote: referenceNote.trim(),
    status: "pending",
    createdAt: serverTimestamp()
  });
}

export function watchAllCoupons(callback, onError) {
  return onSnapshot(collection(db, "coupons"), (snapshot) => {
    callback(snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
  }, onError);
}

export function createCoupon(code, type, value) {
  const ref = doc(db, "coupons", code);
  return runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (snapshot.exists()) throw new Error("الكود ده موجود بالفعل. اختار كود مختلف.");
    transaction.set(ref, {
      code,
      type,
      value,
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });
}

export function setCouponActive(code, active) {
  return updateDoc(doc(db, "coupons", code), { active, updatedAt: serverTimestamp() });
}

export function setAccountSuspended(userId, suspended) {
  return updateDoc(doc(db, "users", userId), { suspended });
}

export function recordStudentActivity(userId, activeSeconds, page, countVisit = false) {
  const seconds = Math.floor(Number(activeSeconds));
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 60) {
    throw new Error("مدة النشاط المسجلة لازم تكون بين صفر و٦٠ ثانية.");
  }
  const update = {
    lastActiveAt: serverTimestamp(),
    lastActivePage: String(page).slice(0, 80)
  };
  if (seconds > 0) update.activitySeconds = increment(seconds);
  if (countVisit) update.visitCount = increment(1);
  return updateDoc(doc(db, "users", userId), update);
}

export function watchPayment(paymentId, callback) {
  return onSnapshot(doc(db, "payments", paymentId), (snapshot) => {
    callback(snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null);
  });
}

export function watchAllPayments(callback) {
  return onSnapshot(query(collection(db, "payments")), (snapshot) => {
    callback(snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
  });
}

export function watchAllUsers(callback) {
  return onSnapshot(collection(db, "users"), (snapshot) => {
    callback(snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
  });
}

export async function decidePayment(paymentId, decision, adminEmail) {
  const paymentRef = doc(db, "payments", paymentId);
  await runTransaction(db, async (transaction) => {
    const paymentSnapshot = await transaction.get(paymentRef);
    if (!paymentSnapshot.exists()) throw new Error("طلب الدفع غير موجود.");
    const payment = paymentSnapshot.data();
    if (payment.status !== "pending") throw new Error("تمت مراجعة هذا الطلب بالفعل.");
    const update = { status: decision, reviewedAt: serverTimestamp(), reviewedBy: adminEmail };
    if (decision === "approved") {
      const userRef = doc(db, "users", payment.userId);
      const userSnapshot = await transaction.get(userRef);
      if (!userSnapshot.exists()) throw new Error("حساب الطالب غير موجود.");
      const profile = userSnapshot.data();
      const unlocked = new Set(profile.unlockedLevels || []);
      const subscriptionMap = { ...(profile.subscriptions || {}) };
      const levelIds = payment.levelId === "bundle_all"
        ? ["level_1", "level_2", "level_3"]
        : payment.levelId === "bundle_2"
          ? payment.selectedLevels
          : [payment.levelId];
      if (!Array.isArray(levelIds) || levelIds.length === 0 || levelIds.some((id) => !["level_1", "level_2", "level_3"].includes(id))) {
        throw new Error("اختيارات المستويات في طلب الدفع غير صالحة.");
      }
      if (payment.levelId === "bundle_2" && (levelIds.length !== 2 || new Set(levelIds).size !== 2)) {
        throw new Error("باقة المستويين لازم تحتوي على مستويين مختلفين بالضبط.");
      }
      for (const levelId of levelIds) {
        unlocked.add(levelId);
        subscriptionMap[levelId] = {
          active: true,
          paymentId,
          packageId: payment.levelId,
          approvedAt: new Date().toISOString()
        };
      }
      if (payment.levelId === "bundle_all" || payment.levelId === "bundle_2") {
        unlocked.add(payment.levelId);
        subscriptionMap[payment.levelId] = { active: true, paymentId };
      }
      transaction.update(userRef, {
        unlockedLevels: [...unlocked],
        subscriptions: subscriptionMap,
        subscribedAt: serverTimestamp()
      });
    }
    transaction.update(paymentRef, update);
  });
}

export async function setLevelAccess(userId, levelId, grant) {
  const ref = doc(db, "users", userId);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists()) throw new Error("حساب الطالب غير موجود.");
    const data = snapshot.data();
    const unlocked = new Set(data.unlockedLevels || []);
    const subscriptions = { ...(data.subscriptions || {}) };
    const levels = levelId === "bundle_all" ? ["level_1", "level_2", "level_3"] : [levelId];
    for (const id of levels) {
      if (grant) {
        unlocked.add(id);
        subscriptions[id] = { active: true, grantedManually: true, updatedAt: new Date().toISOString() };
      } else {
        unlocked.delete(id);
        delete subscriptions[id];
        unlocked.delete("bundle_all");
        delete subscriptions.bundle_all;
      }
    }
    transaction.update(ref, {
      unlockedLevels: [...unlocked],
      subscriptions,
      ...(grant ? { subscribedAt: serverTimestamp() } : {})
    });
  });
}

export function resetStudentLabAttempts(userId) {
  return updateDoc(doc(db, "users", userId), { labProgress: {} });
}

export function saveLessonCompletion(userId, lessonId) {
  return updateDoc(doc(db, "users", userId), {
    [`lessonProgress.${lessonId}`]: {
      completed: true,
      homeworkCompleted: true,
      quizPassed: true,
      assessmentVersion: 1,
      completedAt: serverTimestamp()
    }
  });
}

export function saveLabResult(userId, labId, result) {
  return updateDoc(doc(db, "users", userId), { [`labProgress.${labId}`]: result });
}

export async function saveCoursePrice(courseId, priceEgp) {
  const ref = doc(db, "courses", courseId);
  const existing = await getDoc(ref);
  if (existing.exists()) return setDoc(ref, { priceEgp }, { merge: true });
  const seed = seedCourses.find((item) => item.id === courseId);
  if (!seed) throw new Error("المستوى غير موجود.");
  const { id, ...course } = seed;
  return setDoc(ref, { ...course, priceEgp });
}

export async function saveEditableContent(collectionName, itemId, patch) {
  if (!["lessons", "labs"].includes(collectionName)) throw new Error("نوع المحتوى غير مسموح.");
  return setDoc(doc(db, collectionName, itemId), patch, { merge: true });
}

export async function createEditableContent(collectionName, content) {
  if (!["lessons", "labs"].includes(collectionName)) throw new Error("نوع المحتوى غير مسموح.");
  return addDoc(collection(db, collectionName), content);
}

export function isAdminUser(user) {
  return Boolean(user?.emailVerified && user.email?.toLowerCase() === ADMIN_EMAIL);
}
