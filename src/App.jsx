import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  browserLocalPersistence, createUserWithEmailAndPassword, onAuthStateChanged,
  reload, sendEmailVerification, sendPasswordResetEmail, setPersistence, signInWithEmailAndPassword,
  signInWithPopup, signOut
} from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";
import {
  ADMIN_EMAIL, auth, db, firebaseConfigured, googleProvider, INSTAPAY_URL, PAYMENT_PHONE, TELEGRAM_URL, WALLET_METHODS, WHATSAPP_URL
} from "./firebase";
import {
  createCoupon, createEditableContent, createPaymentRequest, decidePayment, ensureUserProfile,
  getActiveCoupon, getCouponDiscount, isAdminUser, recordStudentActivity, resetStudentLabAttempts,
  saveCoursePrice, saveEditableContent, saveEthicsConsent, saveLabResult, saveLessonCompletion,
  seedAcademyIfNeeded, setAccountSuspended, setCouponActive, setLevelAccess, watchAllCoupons,
  watchAllPayments, watchAllUsers, watchAuth, watchLabs, ETHICS_AGREEMENT_TEXT,
  watchEthicsConsent, watchLessons, watchPayment
} from "./firebaseData";
import { safeCommandReference, seedCourses, seedLabs, seedLessons } from "./seedData";
import { lessonQuizzes } from "./lessonAssessments";
import { canStartLesson, hasCompletedEarlierLessons, isLessonProgressComplete } from "./lessonProgress";

const money = (value) => Number.isFinite(Number(value)) && Number(value) > 0
  ? `${new Intl.NumberFormat("ar-EG").format(Number(value))} ج.م`
  : "يُحدده المشرف";
const routeFor = (path) => {
  if (path === "/" || path === "/index.html") return "site-home";
  if (path === "/admin") return "admin";
  if (path === "/courses" || path === "/courses/") return "courses";
  if (path === "/checkout") return "checkout";
  if (path.startsWith("/learn/")) return "learn";
  return "not-found";
};
const levelParam = () => new URLSearchParams(window.location.search).get("level") || "level_1";
const levelName = (id) => seedCourses.find((item) => item.id === id)?.title || id;
const isUnlocked = (profile, levelId) =>
  profile?.unlockedLevels?.includes(levelId) || profile?.subscriptions?.[levelId]?.active ||
  profile?.unlockedLevels?.includes("bundle_all") || profile?.subscriptions?.bundle_all?.active;

function useAcademyData(enabled) {
  const [courses, setCourses] = useState(seedCourses);
  const [lessons, setLessons] = useState(seedLessons);
  const [labs, setLabs] = useState(seedLabs);
  useEffect(() => {
    if (!db || !enabled) return undefined;
    const stopCourses = watchAuth((items) => setCourses(items));
    const stopLessons = watchLessons(setLessons);
    const stopLabs = watchLabs(setLabs);
    return () => { stopCourses(); stopLessons(); stopLabs(); };
  }, [enabled]);
  return { courses, lessons, labs };
}

function useAccount() {
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [consentStatus, setConsentStatus] = useState("loading");
  const [consentError, setConsentError] = useState("");
  const [accountSuspended, setAccountSuspendedState] = useState(false);
  const suspensionLogout = useRef(false);
  useEffect(() => {
    if (!auth || !db) { setAuthReady(true); setConsentStatus("unavailable"); return undefined; }
    let stopProfile = null;
    let stopConsent = null;
    let activeUid = null;
    const stopAuth = onAuthStateChanged(auth, async (current) => {
      stopProfile?.();
      stopConsent?.();
      stopProfile = null;
      stopConsent = null;
      activeUid = current?.uid || null;
      setUser(current);
      setProfile(null);
      setConsentError("");
      setConsentStatus(current ? "loading" : "signed-out");
      setAuthReady(true);
      if (!current) {
        if (!suspensionLogout.current) setAccountSuspendedState(false);
        suspensionLogout.current = false;
        return;
      }
      if (!current.emailVerified) {
        setConsentStatus("unverified");
        return;
      }
      try {
        await ensureUserProfile(current);
      } catch (error) {
        console.error("Could not initialize the student profile.", error);
      }
      if (activeUid !== current.uid) return;
      stopProfile = onSnapshot(doc(db, "users", current.uid), (snapshot) => {
        const nextProfile = snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
        setProfile(nextProfile);
        if (nextProfile?.suspended === true) {
          setAccountSuspendedState(true);
          suspensionLogout.current = true;
          setConsentStatus("suspended");
          signOut(auth).catch((error) => console.error("Could not sign out a suspended account.", error));
        } else {
          setAccountSuspendedState(false);
        }
      });
      stopConsent = watchEthicsConsent(current.uid, (accepted) => {
        setConsentStatus(accepted ? "accepted" : "required");
      }, (error) => {
        console.error("Could not read the user's ethics agreement.", error);
        setConsentError(firebaseMessage(error));
        setConsentStatus("error");
      });
    });
    return () => { stopProfile?.(); stopConsent?.(); stopAuth(); };
  }, []);
  return { user, profile, authReady, consentStatus, consentError, accountSuspended };
}

function AuthForm({ user, onClose, toast, required = false }) {
  const [mode, setMode] = useState("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function submit(event) {
    event.preventDefault();
    setBusy(true); setError("");
    setNotice("");
    try {
      await setPersistence(auth, browserLocalPersistence);
      if (mode === "reset") {
        await sendPasswordResetEmail(auth, email.trim());
        setNotice("لو البريد مسجل، هيوصلك رابط آمن لإعادة تعيين كلمة المرور.");
        return;
      }
      if (mode === "signup") {
        if (!acceptedTerms) {
          setError("لازم توافق على شروط الاستخدام والخصوصية وقواعد السلامة قبل إنشاء الحساب.");
          return;
        }
        const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await sendEmailVerification(credential.user);
        setPassword("");
        setAcceptedTerms(false);
        setNotice("الحساب اتعمل. افتح رسالة تأكيد البريد، وبعد تأكيده ارجع للصفحة واضغط «تحققت من بريدي».");
        return;
      }
      const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
      if (!credential.user.emailVerified) {
        await sendEmailVerification(credential.user);
        setPassword("");
        setNotice("لسه البريد مش متأكد. بعتنالك رابط تأكيد جديد؛ افتحه وبعدها اضغط «تحققت من بريدي».");
        return;
      }
      toast("تم تسجيل الدخول بالبريد. راجع موافقة شروط المنصة لو دي أول مرة.");
      onClose();
    } catch (err) {
      setError(authMessage(err));
    } finally { setBusy(false); }
  }
  async function googleLogin() {
    setBusy(true); setError(""); setNotice("");
    try {
      await setPersistence(auth, browserLocalPersistence);
      const credential = await signInWithPopup(auth, googleProvider);
      if (!credential.user.emailVerified) {
        await sendEmailVerification(credential.user);
        await signOut(auth);
        setNotice("أكد بريدك الإلكتروني الأول؛ بعتنالك رابط تأكيد.");
        return;
      }
      toast("تم تسجيل الدخول بحساب Google. وافق على شروط المنصة قبل حفظ تقدمك.");
      onClose();
    } catch (err) {
      setError(authMessage(err));
    } finally { setBusy(false); }
  }
  if (user) return <button className="button button-quiet" onClick={() => signOut(auth)}>تسجيل خروج</button>;
  if (!auth) return <div className="modal-backdrop" role="presentation"><section className="auth-modal panel" role="dialog" aria-modal="true" aria-labelledby="auth-title">{!required && <button className="modal-close" onClick={onClose} aria-label="إغلاق">×</button>}<p className="eyebrow">حساب المتعلم</p><h2 id="auth-title">إعداد Firebase مطلوب</h2><p className="muted">تسجيل الدخول محتاج إعدادات Firebase وتفعيل مزود البريد وكلمة المرور من Authentication.</p>{!required && <button className="button button-outline" onClick={onClose}>إغلاق</button>}</section></div>;
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (!required && event.target === event.currentTarget) onClose();
    }}>
      <section className="auth-modal panel" role="dialog" aria-modal="true" aria-labelledby="auth-title">
        {!required && <button className="modal-close" onClick={onClose} aria-label="إغلاق">×</button>}
        <p className="eyebrow">حساب المتعلم</p>
        <h2 id="auth-title">{mode === "signup" ? "إنشاء حساب طالب" : mode === "reset" ? "استعادة كلمة المرور" : "دخول الطالب بالبريد"}</h2>
        <p className="muted">استخدم بريدك وكلمة المرور لحفظ تقدمك والوصول لاشتراكاتك.</p>
        {mode !== "reset" && <div className="segmented auth-mode-switch" role="group" aria-label="نوع الحساب">
          <button type="button" className={mode === "login" ? "selected" : ""} onClick={() => { setMode("login"); setError(""); setNotice(""); }}>دخول</button>
          <button type="button" className={mode === "signup" ? "selected" : ""} onClick={() => { setMode("signup"); setError(""); setNotice(""); }}>إنشاء حساب</button>
        </div>}
        <form className="stack-form" onSubmit={submit}>
          <label>البريد الإلكتروني<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" maxLength="254" required /></label>
          {mode !== "reset" && <label>كلمة المرور<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} minLength={mode === "signup" ? 8 : undefined} required /></label>}
          {mode === "signup" && <label className="signup-terms-check"><input type="checkbox" checked={acceptedTerms} onChange={(event) => setAcceptedTerms(event.target.checked)} /><span>قرأت ووافقت على شروط الاستخدام وسياسة الخصوصية وقواعد السلامة المعروضة قبل بدء الدراسة.</span></label>}
          {error && <p className="inline-error" role="alert">{error}</p>}
          {notice && <p className="auth-notice" role="status">{notice}</p>}
          <button className="button button-primary button-full" disabled={busy || (mode === "signup" && !acceptedTerms)}>{busy ? "لحظة واحدة..." : mode === "signup" ? "إنشاء الحساب وإرسال رابط التأكيد" : mode === "reset" ? "إرسال رابط الاستعادة" : "دخول بالبريد الإلكتروني"}</button>
        </form>
        {mode === "login" && <button className="button button-quiet auth-secondary-link" type="button" onClick={() => { setMode("reset"); setError(""); setNotice(""); }}>نسيت كلمة المرور؟</button>}
        {mode === "reset" && <button className="button button-quiet auth-secondary-link" type="button" onClick={() => { setMode("login"); setError(""); setNotice(""); }}>الرجوع لتسجيل الدخول</button>}
        {mode !== "reset" && googleProvider && <div className="auth-divider"><span>أو</span></div>}
        {mode !== "reset" && googleProvider && <button className="button google-button" disabled={busy} onClick={googleLogin}><GoogleMark />{busy ? "جاري فتح Google..." : "المتابعة باستخدام Google"}</button>}
        <p className="muted small auth-footnote">بنخزن بيانات الحساب والتقدم فقط؛ كلمة مرورك ما بتظهرش للموقع. تأكيد البريد مطلوب قبل استخدام الحساب.</p>
      </section>
    </div>
  );
}

function GoogleMark() {
  return <svg aria-hidden="true" viewBox="0 0 48 48" className="google-mark"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.71 7.18l7.61 5.9c4.45-4.11 7.14-10.16 7.14-17.55Z"/><path fill="#FBBC05" d="M10.53 28.59a14.4 14.4 0 0 1 0-9.18l-7.98-6.19a23.9 23.9 0 0 0 0 21.56l7.98-6.19Z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.9-5.8l-7.61-5.9c-2.12 1.42-4.84 2.26-8.29 2.26-6.26 0-11.57-4.22-13.46-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z"/></svg>;
}

function EthicsConsentGate({ user, status, error, toast }) {
  const [acceptance, setAcceptance] = useState({ terms: false, privacy: false, safety: false });
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState("");
  if (!user || ["signed-out", "accepted", "unavailable"].includes(status)) return null;
  async function resendVerification() {
    setBusy(true); setSaveError("");
    try {
      await sendEmailVerification(user);
      setSaveError("اتبعث رابط تأكيد جديد لبريدك الإلكتروني.");
    } catch (err) { setSaveError(authMessage(err)); }
    finally { setBusy(false); }
  }
  async function accept(event) {
    event.preventDefault();
    if (!acceptance.terms || !acceptance.privacy || !acceptance.safety) return;
    setBusy(true); setSaveError("");
    try {
      await saveEthicsConsent(user.uid);
      toast("اتحفظت موافقتك في حسابك.");
    } catch (err) { setSaveError(firebaseMessage(err)); }
    finally { setBusy(false); }
  }
  if (status === "unverified") return <div className="modal-backdrop consent-backdrop">
    <section className="auth-modal consent-modal panel" role="dialog" aria-modal="true" aria-labelledby="verify-email-title">
      <p className="eyebrow">VERIFY YOUR EMAIL</p>
      <h2 id="verify-email-title">أكد بريدك الإلكتروني</h2>
      <p className="muted">لازم تأكد البريد قبل حفظ التقدم أو فتح الدروس المدفوعة. راجع صندوق الوارد والرسائل غير المرغوب فيها.</p>
      {saveError && <p className="auth-notice" role="status">{saveError}</p>}
      <div className="hero-actions">
        <button className="button button-primary" disabled={busy} onClick={async () => {
          setBusy(true); setSaveError("");
          try {
            await reload(user);
            if (user.emailVerified) window.location.reload();
            else setSaveError("لسه التأكيد ما وصلش للحساب. افتح الرابط من بريدك وجرب تاني.");
          } catch (err) { setSaveError(authMessage(err)); }
          finally { setBusy(false); }
        }}>{busy ? "بنتحقق..." : "تحققت من بريدي — كمّل"}</button>
        <button className="button button-outline" disabled={busy} onClick={resendVerification}>{busy ? "لحظة..." : "إعادة إرسال رابط التأكيد"}</button>
        <button className="button button-quiet" disabled={busy} onClick={() => signOut(auth)}>تسجيل خروج</button>
      </div>
    </section>
  </div>;
  return <div className="modal-backdrop consent-backdrop">
    <section className="auth-modal consent-modal panel" role="dialog" aria-modal="true" aria-labelledby="consent-title">
      <p className="eyebrow">SITE TERMS / SAFETY-V2</p>
      <h2 id="consent-title">{status === "loading" ? "بنتأكد من سجل موافقتك" : status === "error" ? "تعذر التحقق من الموافقة" : "قبل ما تبدأ، راجع تعهد الاستخدام"}</h2>
      {status === "loading"
        ? <p className="consent-loading"><i className="spinner" /> بنحمّل حالة الموافقة المحفوظة لحسابك...</p>
        : status === "error"
        ? <><p className="muted">لا نقدر نفتح الحساب قبل قراءة سجل الموافقة. {error}</p><button className="button button-outline" onClick={() => signOut(auth)}>تسجيل خروج</button></>
        : <form className="stack-form" onSubmit={accept}>
          <div className="consent-copy">
            <p>{ETHICS_AGREEMENT_TEXT}</p>
            <p>استخدام البيانات: بنستخدم بريدك واسمك لحماية الحساب، وحفظ تقدم الدروس وطلبات الاشتراك، وقياس مدة النشاط التقريبية لما تبويب المنصة يكون ظاهر، مع تسجيل آخر وقت وصفحة داخل الموقع. مش بنراقب جهازك أو نشاطك خارجه، وما تكتبش بيانات سرية أو كلمات مرور داخل المختبرات أو الملاحظات.</p>
            <p>قواعد المنصة: احترم حقوق الآخرين، وما تختبرش أي موقع أو جهاز أو حساب حقيقي من غير إذن مكتوب ونطاق واضح. التدريبات هنا محاكاة دفاعية ببيانات افتراضية.</p>
            <p>تتسجل موافقتك على حسابك مع نسخة النص ووقت الموافقة. كلمة مرور البريد لا تصل إلينا.</p>
          </div>
          <label className="consent-check"><input type="checkbox" checked={acceptance.terms} onChange={(event) => setAcceptance({ ...acceptance, terms: event.target.checked })} /><span>قرأت ووافقت على شروط استخدام الموقع.</span></label>
          <label className="consent-check"><input type="checkbox" checked={acceptance.privacy} onChange={(event) => setAcceptance({ ...acceptance, privacy: event.target.checked })} /><span>قرأت سياسة الخصوصية وفهمت تسجيل التقدم ووقت النشاط التقريبي وآخر صفحة داخل المنصة.</span></label>
          <label className="consent-check"><input type="checkbox" checked={acceptance.safety} onChange={(event) => setAcceptance({ ...acceptance, safety: event.target.checked })} /><span>أوافق على قواعد السلامة والتدريب المصرّح به فقط.</span></label>
          {saveError && <p className="inline-error" role="alert">{saveError}</p>}
          <button className="button button-primary" disabled={!acceptance.terms || !acceptance.privacy || !acceptance.safety || busy}>{busy ? "جاري حفظ الموافقة..." : "أوافق وأحفظ موافقتي"}</button>
          <button className="button button-quiet" type="button" onClick={() => signOut(auth)}>مش موافق — تسجيل خروج</button>
        </form>}
    </section>
  </div>;
}

function AppHeader({ user, openAuth, toast }) {
  return (
    <header className="academy-header">
      <a href="/courses" className="academy-brand"><span className="brand-symbol">CF</span><span><b>CyberForge Academy</b><small>تعلم عملي · دفاعي · آمن</small></span></a>
      <nav aria-label="التنقل"><a href="/courses">المستويات</a><a href="/#paths">المنهج الكامل</a>{isAdminUser(user) && <a href="/admin">الإدارة</a>}</nav>
      {user
        ? <div className="user-chip"><span className="online-dot" />{user.displayName || user.email}<button onClick={() => signOut(auth)}>خروج</button></div>
        : <button className="button button-outline" onClick={openAuth}>دخول المتعلم</button>}
    </header>
  );
}

function CourseCatalog({ courses, lessons, labs, profile, user }) {
  return (
    <>
      <section className="academy-hero">
        <div className="hero-copy">
          <p className="eyebrow"><span className="pulse-dot" /> CYBERFORGE // TRAINING SYSTEM</p>
          <h1>اتعلّم الأمن السيبراني<br /><span>خطوة بخطوة، من الصفر.</span></h1>
          <p className="hero-intro">منهج عربي بالمصري، أمثلة مفهومة، ومختبرات محاكاة شغالة جوه المتصفح. مفيش اتصال بأهداف حقيقية.</p>
          <div className="hero-actions"><a className="button button-primary" href="#tiers">اختار مستواك <span>←</span></a><a className="text-link" href="/#paths">شوف المنهج السابق</a></div>
          <div className="hero-metrics"><span><b>٣</b> مستويات تدريجية</span><span><b>{lessons.length}</b> درس تأسيسي</span><span><b>{labs.length}</b> مختبر محاكى</span></div>
        </div>
        <div className="hero-visual" aria-label="رسم توضيحي لشبكة مركز عمليات أمنية">
          <div className="orbit orbit-one" /><div className="orbit orbit-two" />
          <div className="core-node"><span>CF</span><small>SECURE<br />LEARNING</small></div>
          <div className="orbit-node node-a"><i>01</i><span>NETWORK</span></div><div className="orbit-node node-b"><i>02</i><span>WEB</span></div><div className="orbit-node node-c"><i>03</i><span>SOC</span></div>
          <div className="signal-card"><span className="signal-bars">▂ ▄ ▆ ▃ ▇</span><small>LAB STATUS <b>SIMULATED</b></small></div>
        </div>
      </section>
      <section className="tier-section" id="tiers">
        <div className="section-title"><div><p className="eyebrow">THREE LEVELS / YOUR NEXT STEP</p><h2>رحلتك من الفضول للاحتراف</h2></div><p>٣ مستويات واضحة؛ كل واحد متقسم لمحطات قصيرة تخليك فاهم بتتعلم إيه والخطوة الجاية فين.</p></div>
        <div className="tier-grid">
          {courses.filter((item) => item.id.startsWith("level_")).map((course) => {
            const owned = isUnlocked(profile, course.id);
            return <article className={`tier-card accent-${course.accent}`} key={course.id}>
              <div className="tier-card-top"><span className="tier-index">{course.number}</span><span className="tier-state">{owned ? "مفتوح بالكامل ✓" : "درسان للتجربة"}</span></div>
              <p className="eyebrow">{course.subtitle}</p><h3>{course.title}</h3>
              <p className="tier-focus">{course.focus}</p>
              <div className="journey-preview"><span className="journey-label">محطات التعلّم</span>{course.learningJourney?.map((step, index) => <div className="journey-step" key={step.title}><span>{String(index + 1).padStart(2, "0")}</span><div><b>{step.title}</b><small>{step.detail}</small></div></div>)}</div>
              <div className="tier-role"><span>المسار الوظيفي</span><b>{course.targetRole}</b></div>
              <div className="tier-stats"><span><b>{lessons.filter((item) => item.levelId === course.id).length}</b> درس</span><span><b>{labs.filter((item) => item.levelId === course.id).length}</b> مختبر</span><strong>{money(course.priceEgp)}</strong></div>
              <a className="button button-primary button-full" href={`/learn/${course.id}`}>{owned ? "كمّل التعلّم" : "ابدأ الدرسين المجانيين"} <span>←</span></a>
              {!owned && <a className="tier-subscribe-link" href={`/checkout?level=${course.id}`}>اشترك وافتح باقي الدروس والمختبرات</a>}
            </article>;
          })}
        </div>
        <div className="offer-grid" aria-label="عروض الاشتراك والتدريب المباشر">
          {courses.filter((item) => item.id === "bundle_2" || item.id === "bundle_all").map((offer) => (
            <article className={`offer-card panel ${offer.id === "bundle_all" ? "offer-featured" : ""}`} key={offer.id}>
              <p className="eyebrow">{offer.id === "bundle_all" ? "ALL ACCESS" : "CHOOSE YOUR PATH"}</p>
              <h3>{offer.title}</h3>
              <p>{offer.focus}</p>
              <strong>{money(offer.priceEgp)}</strong>
              <a className="button button-outline button-full" href={`/checkout?level=${offer.id}`}>اشترك في {offer.id === "bundle_all" ? "المستويات الثلاثة" : "مستويين"} <span>←</span></a>
            </article>
          ))}
          <article className="offer-card panel coaching-card">
            <p className="eyebrow">LIVE 1:1 MENTORING</p>
            <h3>تدريب مباشر مع تواصل شخصي</h3>
            <p>جلسات تعلّم مباشرة ومتابعة شخصية. تواصل لتنسيق المحتوى والمواعيد قبل الدفع.</p>
            <strong>١٬٦٠٠ ج.م</strong>
            <div className="coaching-links">
              <a className="button button-primary" href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer">واتساب</a>
              <a className="button button-outline" href={TELEGRAM_URL} target="_blank" rel="noopener noreferrer">تيليجرام</a>
            </div>
          </article>
        </div>
      </section>
      {!user && <section className="notice-strip"><span>◈</span><p>سجّل الدخول علشان تحفظ تقدمك وطلبات الاشتراك. كل التدريب العملي هنا محاكاة ببيانات مصطنعة.</p></section>}
    </>
  );
}

function Checkout({ courses, user, profile, authReady, openAuth, toast }) {
  const queryParams = new URLSearchParams(window.location.search);
  const [paymentId, setPaymentId] = useState(queryParams.get("payment") || "");
  const [payment, setPayment] = useState(null);
  const [sending, setSending] = useState(false);
  const [senderInfo, setSenderInfo] = useState("");
  const [referenceNote, setReferenceNote] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState(null);
  const [couponNotice, setCouponNotice] = useState("");
  const [couponBusy, setCouponBusy] = useState(false);
  const level = courses.find((item) => item.id === levelParam());
  const [selectedLevels, setSelectedLevels] = useState([]);
  const isTwoLevelBundle = level?.id === "bundle_2";
  const individualLevels = courses.filter((item) => item.id.startsWith("level_"));
  const couponDiscount = coupon ? getCouponDiscount(level?.priceEgp, coupon) : 0;
  const totalAmount = Number(level?.priceEgp || 0) - couponDiscount;

  useEffect(() => {
    if (level?.id === "bundle_all") setSelectedLevels(individualLevels.map((item) => item.id));
    else if (level?.id?.startsWith("level_")) setSelectedLevels([level.id]);
    else setSelectedLevels([]);
  }, [level?.id]);

  useEffect(() => {
    if (!paymentId || !db) return undefined;
    return watchPayment(paymentId, (value) => setPayment(value));
  }, [paymentId]);

  useEffect(() => {
    if (payment?.status === "approved" && payment.levelId) {
      const target = payment.selectedLevels?.[0] || (payment.levelId === "bundle_all" || payment.levelId === "bundle_2" ? "level_1" : payment.levelId);
      window.location.replace(`/learn/${target}`);
    }
  }, [payment]);

  function toggleLevel(levelId) {
    setSelectedLevels((current) => current.includes(levelId)
      ? current.filter((id) => id !== levelId)
      : current.length < 2 ? [...current, levelId] : current);
  }

  async function applyCoupon() {
    const code = couponInput.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,24}$/.test(code)) {
      setCoupon(null);
      setCouponNotice("اكتب كود من ٣ إلى ٢٤ حرف أو رقم.");
      return;
    }
    setCouponBusy(true);
    setCouponNotice("");
    try {
      const loaded = await getActiveCoupon(code);
      if (getCouponDiscount(level?.priceEgp, loaded) <= 0) throw new Error("الكوبون مش مناسب للسعر الحالي.");
      setCoupon({ ...loaded, code });
      setCouponInput(code);
      setCouponNotice("الكوبون اتطبق بنجاح.");
    } catch (err) {
      setCoupon(null);
      setCouponNotice(firebaseMessage(err));
    } finally {
      setCouponBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (!user || !level) return;
    if (coupon && couponDiscount <= 0) {
      setError("الكوبون مش مناسب للسعر الحالي. احذفه أو راجع الكود.");
      return;
    }
    if (isTwoLevelBundle && selectedLevels.length !== 2) {
      setError("اختار مستويين بالضبط علشان تكمل الاشتراك.");
      return;
    }
    setSending(true); setError("");
    try {
      const levelsToUnlock = level.id === "bundle_all"
        ? individualLevels.map((item) => item.id)
        : isTwoLevelBundle ? selectedLevels : [level.id];
      const result = await createPaymentRequest(user, level, levelsToUnlock, senderInfo, referenceNote, coupon);
      setPaymentId(result.id);
      const next = new URL(window.location.href);
      next.searchParams.set("payment", result.id);
      window.history.replaceState({}, "", next);
      toast("وصل طلب التحويل للمراجعة.");
    } catch (err) { setError(firebaseMessage(err)); }
    finally { setSending(false); }
  }

  async function copyNumber() {
    try { await navigator.clipboard.writeText(PAYMENT_PHONE); setCopied(true); toast("اتنسخ رقم التحويل."); }
    catch { setError("المتصفح منع النسخ؛ انسخ الرقم يدويًا."); }
  }

  if (!level) return <main className="page-wrap"><div className="panel"><h1>المستوى غير موجود</h1><a href="/courses">الرجوع للمستويات</a></div></main>;
  if (paymentId) return <main className="page-wrap narrow"><div className={`payment-status panel status-${payment?.status || "pending"}`}>
    <span className="status-icon">{payment?.status === "rejected" ? "!" : payment?.status === "approved" ? "✓" : <i className="spinner" />}</span>
    <p className="eyebrow">PAYMENT REQUEST · {paymentId.slice(0, 7)}</p>
    <h1>{payment?.status === "rejected" ? "محتاجين نراجع بيانات التحويل" : payment?.status === "approved" ? "تم تأكيد اشتراكك" : "طلبك وصل، بنراجع التحويل"}</h1>
    <p>{payment?.status === "rejected" ? "راجع رقم المرسل أو مرجع التحويل، وتواصل مع الدعم قبل إرسال طلب جديد." : "بعد ما المشرف يطابق التحويل يدويًا، هيتفتح المستوى تلقائيًا هنا. ما بنأكدش التحويل آليًا."}</p>
    <span className="status-pill">{payment?.status || "pending"}</span>
    {payment?.status === "rejected" && <a href={`/checkout?level=${payment.levelId}`} className="button button-outline">الرجوع للدفع</a>}
  </div></main>;

  return <main className="page-wrap checkout-layout">
    <section className="checkout-main">
      <a href="/courses" className="back-link">← كل المستويات</a>
      <p className="eyebrow">SECURE ENROLLMENT / CHECKOUT</p><h1>تأكيد الاشتراك</h1>
      <p className="muted">التحويل يدوي، وتفعيل المستوى بيتم بعد مراجعة المشرف للطلب.</p>
      <div className="panel checkout-panel">
        <div className="checkout-course"><span className="tier-index">{level.number}</span><div><small>{level.subtitle}</small><h2>{level.title}</h2></div><strong>{money(level.priceEgp)}</strong></div>
        {isTwoLevelBundle && <fieldset className="level-picker">
          <legend>اختار مستويين للدراسة</legend>
          <p>السعر ٤٠٠ ج.م للمستويين معًا. اختار مستويين بالضبط.</p>
          {individualLevels.map((item) => <label key={item.id}>
            <input type="checkbox" checked={selectedLevels.includes(item.id)} onChange={() => toggleLevel(item.id)} disabled={!selectedLevels.includes(item.id) && selectedLevels.length >= 2} />
            <span><b>{item.number} — {item.title}</b><small>{item.targetRole}</small></span>
          </label>)}
          <small className="selection-count">{selectedLevels.length} من ٢ مستويات مختارة</small>
        </fieldset>}
        <div className="coupon-box">
          <label htmlFor="checkout-coupon">كود الخصم</label>
          <div className="coupon-entry">
            <input id="checkout-coupon" value={couponInput} onChange={(event) => {
              setCouponInput(event.target.value.toUpperCase());
              setCoupon(null);
              setCouponNotice("");
            }} maxLength="24" autoCapitalize="characters" placeholder="مثال: WELCOME10" />
            <button type="button" className="button button-outline" disabled={couponBusy || !couponInput.trim()} onClick={applyCoupon}>{couponBusy ? "بنتحقق..." : "تطبيق"}</button>
            {coupon && <button type="button" className="button button-quiet" onClick={() => { setCoupon(null); setCouponInput(""); setCouponNotice(""); }}>إزالة</button>}
          </div>
          {couponNotice && <small className={`coupon-feedback ${coupon ? "success" : ""}`} role="status">{couponNotice}</small>}
          {coupon && couponDiscount > 0 && <div className="checkout-total">
            <span>الخصم ({coupon.code})</span><strong>− {money(couponDiscount)}</strong>
          </div>}
          <div className="checkout-total checkout-total-final"><span>المبلغ المطلوب تحويله</span><strong>{money(totalAmount)}</strong></div>
        </div>
        <div className="payment-methods"><span className="payment-icon">↗</span><div><b>وسائل الدفع</b><small>{WALLET_METHODS}</small></div></div>
        <a className="button button-primary button-full instapay-button" href={INSTAPAY_URL} target="_blank" rel="noopener noreferrer">⚡ الدفع المباشر عبر InstaPay <span>↗</span></a>
        <div className="number-copy"><div><small>رقم الاستلام / InstaPay</small><strong dir="ltr">{PAYMENT_PHONE}</strong></div><button className="button button-outline" onClick={copyNumber}>{copied ? "اتنسخ ✓" : "نسخ الرقم"}</button></div>
        {!firebaseConfigured && <div className="inline-warning">Firebase غير مُعدّ بعد. أضف إعدادات المشروع في ملف <code>.env</code> لتسجيل الدخول وإرسال الطلب.</div>}
        {authReady && !user && <div className="login-required"><p>لازم تسجّل الدخول قبل إرسال طلب الدفع علشان الاشتراك يرتبط بحسابك.</p><button className="button button-outline" onClick={openAuth}>دخول / إنشاء حساب</button></div>}
        {user && !paymentId && <form className="stack-form payment-form" onSubmit={submit}>
          <label>رقم المرسل أو عنوان InstaPay (IPA)<input value={senderInfo} onChange={(event) => setSenderInfo(event.target.value)} minLength="3" maxLength="120" required placeholder="الرقم أو العنوان المستخدم في التحويل" /></label>
          <label>مرجع التحويل / آخر ٤ أرقام <span className="muted">(اختياري)</span><input value={referenceNote} onChange={(event) => setReferenceNote(event.target.value)} maxLength="120" placeholder="اكتب مرجع يساعدنا في المطابقة" /></label>
          {(!Number.isFinite(Number(level.priceEgp)) || Number(level.priceEgp) <= 0) && <div className="inline-warning">السعر غير متاح حاليًا. تواصل مع إدارة المنصة.</div>}
          {error && <p className="inline-error">{error}</p>}
          <button className="button button-primary button-full" disabled={sending || (isTwoLevelBundle && selectedLevels.length !== 2) || !Number.isFinite(Number(level.priceEgp)) || Number(level.priceEgp) <= 0 || totalAmount <= 0}>
            {sending ? "بنبعت الطلب..." : "✅ أتممت التحويل — تأكيد الطلب"}
          </button>
        </form>}
        <p className="microcopy">إرسال النموذج معناه إنك أتممت التحويل. الطلب يفضل معلق لحد ما المشرف يراجعه يدويًا.</p>
      </div>
    </section>
    <aside className="checkout-aside"><div className="panel"><p className="eyebrow">WHAT HAPPENS NEXT</p><h3>مراجعة واضحة وآمنة</h3><ol><li><b>حوّل المبلغ</b><span>من InstaPay أو محفظتك للرقم الموضح.</span></li><li><b>ابعت بيانات المطابقة</b><span>اكتب رقم المرسل، والمرجع لو متاح.</span></li><li><b>استنى التأكيد</b><span>المشرف يراجع الإشعار ويعتمد الطلب يدويًا.</span></li><li><b>ابدأ التعلّم</b><span>هتنتقل للمستوى تلقائيًا بعد الاعتماد.</span></li></ol><div className="safe-note">🔒 ما تبعتش كلمة مرور أو رمز تحقق في ملاحظة التحويل.</div></div></aside>
  </main>;
}

function LessonReader({ lesson, complete, isComplete }) {
  const homework = lesson.practice?.length ? lesson.practice : [lesson.objective || lesson.title];
  const quiz = lessonQuizzes[lesson.id] || {
    question: `اختار أفضل خلاصة لدرس «${lesson.title}».`,
    options: [
      lesson.takeaway || lesson.objective || "راجع الدرس واتبع خطواته الدفاعية.",
      "نفذ تغييرات خارج نطاقك من غير موافقة.",
      "شارك البيانات الحساسة في قناة عامة."
    ],
    correctIndex: 0
  };
  const [finishedHomework, setFinishedHomework] = useState([]);
  const [selectedAnswer, setSelectedAnswer] = useState("");
  const [quizPassed, setQuizPassed] = useState(false);
  const [quizFeedback, setQuizFeedback] = useState("");
  const [saving, setSaving] = useState(false);
  const homeworkDone = homework.every((_, index) => finishedHomework.includes(index));

  function checkQuiz() {
    if (selectedAnswer === "") {
      setQuizFeedback("اختار إجابة الأول.");
      return;
    }
    const passed = Number(selectedAnswer) === quiz.correctIndex;
    setQuizPassed(passed);
    setQuizFeedback(passed ? "إجابة صحيحة — الاختبار اتسجل بنجاح." : "الإجابة مش صحيحة. راجع الدرس وحاول تاني.");
  }

  async function finishLesson() {
    setSaving(true);
    try { await complete(); }
    finally { setSaving(false); }
  }

  return <article className="lesson-reader panel">
    <p className="eyebrow">LESSON {String(lesson.order).padStart(2, "0")} / {levelName(lesson.levelId)}</p><h2>{lesson.title}</h2>
    <div className="objective-box"><b>هدف الدرس</b><p>{lesson.objective}</p></div>
    <h3>الشرح من البداية</h3>
    {lesson.theory?.map((paragraph, index) => <p className="lesson-paragraph" key={index}>{paragraph}</p>)}
    {lesson.chapters?.map((chapter) => <section className="lesson-chapter" key={chapter.title}><h4>{chapter.title}</h4><p>{chapter.text}</p></section>)}
    {lesson.terms?.length > 0 && <div className="terms-box"><h3>مصطلحات مهمة</h3><dl>{lesson.terms.map(([term, definition]) => <div key={term}><dt>{term}</dt><dd>{definition}</dd></div>)}</dl></div>}
    {lesson.snippet && <div className="code-sample"><div className="code-title"><span>{lesson.snippetLabel}</span><span className="code-lights">● ● ●</span></div><pre dir="ltr"><code>{lesson.snippet}</code></pre></div>}
    <section className="lesson-homework">
      <h3>واجب الدرس</h3>
      <p>نفّذ كل مهمة في بيئة التدريب الآمنة، وبعد ما تخلص علّم عليها عشان تفتح الاختبار.</p>
      {homework.map((task, index) => <label className="homework-task" key={`${lesson.id}-homework-${index}`}>
        <input type="checkbox" checked={finishedHomework.includes(index)} disabled={isComplete} onChange={(event) => {
          setFinishedHomework((current) => event.target.checked
            ? [...current, index]
            : current.filter((item) => item !== index));
          setQuizPassed(false);
          setQuizFeedback("");
        }} />
        <span>{task}</span>
      </label>)}
    </section>
    <fieldset className="lesson-quiz" disabled={!homeworkDone || isComplete}>
      <legend>اختبار الدرس</legend>
      <p>{quiz.question}</p>
      {quiz.options.map((option, index) => <label className="quiz-option" key={`${lesson.id}-quiz-${index}`}>
        <input type="radio" name={`lesson-quiz-${lesson.id}`} value={index} checked={selectedAnswer === String(index)} onChange={(event) => {
          setSelectedAnswer(event.target.value);
          setQuizPassed(false);
          setQuizFeedback("");
        }} />
        <span>{option}</span>
      </label>)}
      <button className="button button-outline" type="button" onClick={checkQuiz} disabled={selectedAnswer === ""}>تحقق من الإجابة</button>
      {quizFeedback && <p className={`quiz-feedback ${quizPassed ? "success" : ""}`} role="status">{quizFeedback}</p>}
    </fieldset>
    <div className="takeaway-box"><b>الخلاصة الدفاعية</b><p>{lesson.takeaway}</p></div>
    <button className={`button ${isComplete ? "button-complete" : "button-primary"}`} onClick={finishLesson} disabled={isComplete || saving || !homeworkDone || !quizPassed}>{isComplete ? "اكتمل الدرس ✓" : saving ? "بنسجل تقدمك..." : "إتمام الدرس وفتح التالي"}</button>
  </article>;
}

function LabSimulator({ lab, user, profile, onProgress }) {
  const [lines, setLines] = useState([`CyberForge isolated lab: ${lab.title}`, "اكتب help لعرض الأوامر الآمنة."]);
  const [command, setCommand] = useState("");
  const [history, setHistory] = useState([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [notice, setNotice] = useState("");
  const inputRef = useRef(null);
  const progress = profile?.labProgress?.[lab.id] || {};
  const files = lab.files || {};

  function append(text) { setLines((current) => [...current.slice(-70), ...String(text).split("\n")]); }
  async function submitFlag(value) {
    const attempts = Number(progress.attempts || 0) + 1;
    if (value.trim() === lab.expectedFlag) {
      const result = { status: "passed", attempts, score: Math.max(50, 100 - ((attempts - 1) * 10)), completedAt: new Date().toISOString() };
      await saveLabResult(user.uid, lab.id, result);
      setNotice(lab.successText);
      append("✓ تحقق المختبر: " + lab.successText);
    } else {
      const result = { status: "in_progress", attempts, score: 0 };
      await saveLabResult(user.uid, lab.id, result);
      setNotice("الإجابة مش مطابقة. راجع الملفات التدريبية ومبدأ السلامة وحاول تاني.");
      append("✕ رمز التحقق غير صحيح. راجع البيانات المصطنعة وجرب مرة أخرى.");
    }
  }
  async function run(value) {
    const input = value.trim();
    if (!input) return;
    setHistory((items) => [...items, input]);
    setHistoryIndex(-1);
    append(`learner@cyberforge:~$ ${input}`);
    const [name, ...args] = input.split(/\s+/);
    const argText = input.slice(name.length).trim();
    if (name === "help") append(safeCommandReference.map(([cmd, desc]) => `${cmd.padEnd(27)} ${desc}`).join("\n"));
    else if (name === "clear") setLines([]);
    else if (name === "history") append(history.concat(input).map((item, index) => `${index + 1}  ${item}`).join("\n"));
    else if (name === "whoami") append("learner (simulated)");
    else if (name === "id") append("uid=1000(learner) gid=1000(training)");
    else if (name === "pwd") append("/home/learner");
    else if (name === "ls") {
      const path = args[0] || "/lab";
      if (path === "/lab" || path === "lab" || path === ".") append(Object.keys(files).map((file) => file.split("/").pop()).join("  "));
      else if (files[path]) append(path.split("/").pop());
      else append("المسار مش موجود في مساحة التدريب.");
    } else if (name === "cat") {
      const path = args[0];
      if (!path) append("استخدم: cat <file>");
      else {
        const file = files[path] || files[`/lab/${path.replace(/^\.?\//, "")}`] || Object.entries(files).find(([key]) => key.endsWith(`/${path}`))?.[1];
        append(file || "الملف غير موجود في المحاكاة.");
      }
    } else if (name === "grep") {
      const target = args.pop();
      const term = args.join(" ");
      const file = files[target] || files[`/lab/${String(target).replace(/^\.?\//, "")}`] || Object.entries(files).find(([key]) => key.endsWith(`/${target}`))?.[1];
      append(!term || !target ? "استخدم: grep <word> <file>" : file ? file.split("\n").filter((line) => line.toLowerCase().includes(term.toLowerCase())).join("\n") || "مفيش سطر مطابق." : "الملف غير موجود في المحاكاة.");
    } else if (name === "ss" || name === "netstat") {
      append((files["/lab/connections.txt"] || "tcp LISTEN 0.0.0.0:443 training.local (simulated)").replaceAll("FLAG{HTTPS_PORT_443}", "[training marker]"));
    } else if (name === "curl") {
      append(args[0] === "training.local" ? "HTTP/1.1 200 OK\nContent-Type: text/plain\n\nCyberForge fixed training response." : "رفض: المحاكاة لا تتصل بأي وجهة خارجية.");
    } else if (name === "nmap") {
      append(args[0] === "training.local" ? "SIMULATION ONLY\ntraining.local  tcp/443  open|filtered  https" : "للمختبر فقط: استخدم nmap training.local. لا يتم إرسال حزم.");
    } else if (name === "submit" || name === "report") {
      try { await submitFlag(argText); } catch (error) { setNotice(firebaseMessage(error)); }
    } else if (name === "cd") append(args[0] === "/lab" ? "تم الانتقال لمجلد المحاكاة." : "المحاكي للقراءة فقط؛ الملفات التدريبية موجودة تحت /lab.");
    else append("الأمر غير موجود أو غير مسموح في المختبر. اكتب help.");
  }

  return <section className="lab-runner">
    <div className="lab-description"><div><p className="eyebrow">VIRTUAL LAB / ISOLATED</p><h3>{lab.title}</h3><p>{lab.objective}</p></div><span className={`lab-status ${progress.status === "passed" ? "passed" : ""}`}>{progress.status === "passed" ? "اجتاز ✓" : progress.status === "in_progress" ? "قيد التدريب" : "لم يبدأ"}</span></div>
    <div className="lab-task"><b>المهمة</b><p>{lab.instructions}</p></div>
    <div className="terminal-window" onClick={() => inputRef.current?.focus()}>
      <div className="terminal-bar"><span className="terminal-lights">● ● ●</span><span>training-shell — local simulation</span><span>SAFE MODE</span></div>
      <div className="terminal-output" aria-live="polite">{lines.map((line, index) => <div key={`${index}-${line}`} className={line.startsWith("learner@") ? "terminal-command" : ""}>{line || "\u00a0"}</div>)}</div>
      <form className="terminal-input-row" onSubmit={(event) => { event.preventDefault(); const current = command; setCommand(""); run(current); }}>
        <span>learner@cyberforge:~$</span><input ref={inputRef} value={command} onChange={(event) => setCommand(event.target.value)} aria-label="أدخل أمر محاكاة" autoComplete="off" spellCheck="false" onKeyDown={(event) => {
          if (event.key === "ArrowUp") { event.preventDefault(); const next = Math.max(0, historyIndex < 0 ? history.length - 1 : historyIndex - 1); setHistoryIndex(next); setCommand(history[next] || ""); }
          if (event.key === "ArrowDown") { event.preventDefault(); const next = Math.min(history.length, historyIndex + 1); setHistoryIndex(next === history.length ? -1 : next); setCommand(history[next] || ""); }
        }} />
      </form>
    </div>
    <div className="terminal-foot"><span>الملفات والنتائج مصطنعة، ولا يوجد shell حقيقي.</span><span>المحاولات: {Number(progress.attempts || 0)}</span></div>
    {notice && <div className={`lab-notice ${progress.status === "passed" ? "success" : ""}`} role="status">{notice}</div>}
    <details className="command-cheatsheet"><summary>مرجع الأوامر المتاحة</summary><div>{safeCommandReference.map(([cmd, desc]) => <p key={cmd}><code>{cmd}</code><span>{desc}</span></p>)}</div></details>
  </section>;
}

function LearningWorkspace({ levelId, courses, lessons, labs, user, profile, authReady, consentStatus, openAuth }) {
  const course = courses.find((item) => item.id === levelId);
  const levelLessons = lessons.filter((item) => item.levelId === levelId).sort((a, b) => a.order - b.order);
  const levelLabs = labs.filter((item) => item.levelId === levelId).sort((a, b) => a.order - b.order);
  const [selectedLesson, setSelectedLesson] = useState(levelLessons[0]?.id || "");
  const [activeLabId, setActiveLabId] = useState(levelLabs[0]?.id || "");
  const [error, setError] = useState("");
  const lesson = levelLessons.find((item) => item.id === selectedLesson);
  const activeLab = levelLabs.find((item) => item.id === activeLabId);
  const completeLessons = levelLessons.filter((item) => isLessonProgressComplete(profile?.lessonProgress?.[item.id])).length;
  const passedLabs = levelLabs.filter((item) => profile?.labProgress?.[item.id]?.status === "passed").length;
  const admin = isAdminUser(user);
  const allowed = isUnlocked(profile, levelId) || admin;
  const lessonStartAllowed = canStartLesson(user, consentStatus);
  const lessonIndex = levelLessons.findIndex((item) => item.id === selectedLesson);
  const subscriptionLocked = !allowed && lessonIndex >= 2;
  const sequenceLocked = !admin && !hasCompletedEarlierLessons(levelLessons, lessonIndex, profile?.lessonProgress);
  const lessonLocked = subscriptionLocked || sequenceLocked;
  if (!authReady) return <main className="page-wrap"><div className="loading-panel">بنتأكد من حسابك...</div></main>;
  if (!course) return <main className="page-wrap"><div className="panel"><h1>المستوى غير موجود</h1><a href="/courses">المستويات</a></div></main>;

  async function completeLesson() {
    if (!user) {
      openAuth();
      return false;
    }
    try {
      await saveLessonCompletion(user.uid, lesson.id);
      return true;
    } catch (err) {
      setError(firebaseMessage(err));
      return false;
    }
  }

  return <main className="workspace-wrap">
    <div className="workspace-heading"><div><a href="/courses" className="back-link">← كل المستويات</a><p className="eyebrow">{course.subtitle} / WORKSPACE</p><h1>{course.title}</h1><p>{course.focus}</p></div><div className="workspace-overview"><div><b>{completeLessons}/{levelLessons.length}</b><span>دروس مكتملة</span></div><div><b>{passedLabs}/{levelLabs.length}</b><span>مختبرات مجتازة</span></div></div></div>
    <div className="progress-track"><span style={{ width: `${levelLessons.length ? completeLessons / levelLessons.length * 100 : 0}%` }} /></div>
    <div className="workspace-tabs"><a className="active" href="#lesson-content">الدروس <span>{levelLessons.length}</span></a><a href="#virtual-labs">المختبرات <span>{levelLabs.length}</span></a><span className="safe-label">● بيئة محاكاة آمنة</span></div>
    <div className="workspace-columns">
      <aside className="lesson-list panel"><p className="eyebrow">COURSE MAP</p>{levelLessons.map((item, index) => {
        const lockedBySubscription = !allowed && index >= 2;
        const lockedBySequence = !admin && !hasCompletedEarlierLessons(levelLessons, index, profile?.lessonProgress);
        const locked = lockedBySubscription || lockedBySequence;
        const status = lockedBySubscription ? "بعد الاشتراك 🔒"
          : lockedBySequence ? "أكمل الدرس السابق 🔒"
            : !lessonStartAllowed ? "سجّل الدخول للبدء 🔒"
              : isLessonProgressComplete(profile?.lessonProgress?.[item.id]) ? "مكتمل ✓"
                : index < 2 && !allowed ? "درس مجاني للتجربة" : "درس تعليمي";
        return <button key={item.id} disabled={locked} className={`${item.id === selectedLesson ? "selected" : ""} ${locked ? "locked" : ""}`} onClick={() => setSelectedLesson(item.id)}><span className="lesson-number">{String(item.order).padStart(2, "0")}</span><span>{item.title}<small>{status}</small></span></button>;
      })}</aside>
      <div className="workspace-content" id="lesson-content">
        {lesson && !lessonLocked && lessonStartAllowed && <LessonReader key={lesson.id} lesson={lesson} isComplete={isLessonProgressComplete(profile?.lessonProgress?.[lesson.id])} complete={completeLesson} />}
        {lesson && !lessonLocked && !lessonStartAllowed && <section className="panel gated-panel lesson-sequence-note"><span className="lock-icon">🔐</span><p className="eyebrow">STUDENT ACCOUNT REQUIRED</p><h2>{!user ? "سجّل حسابك قبل ما تبدأ" : !user.emailVerified ? "أكد بريدك قبل ما تبدأ" : "وافق على شروط المنصة الأول"}</h2><p>{!user ? "سجّل الدخول أو أنشئ حساب طالب علشان تبدأ الدرس ويتحفظ تقدمك." : !user.emailVerified ? "تأكيد البريد مطلوب قبل عرض الدروس وحفظ تقدمك." : "أكمل الموافقة على الشروط والخصوصية وقواعد السلامة علشان تفتح محتوى الدرس."}</p>{!user && <button className="button button-primary" onClick={openAuth}>دخول / إنشاء حساب</button>}</section>}
        {subscriptionLocked && <section className="panel gated-panel lesson-paywall"><span className="lock-icon">⌑</span><p className="eyebrow">SUBSCRIPTION REQUIRED</p><h2>كمّل باقي دروس المستوى</h2><p>أول درسين متاحين للتجربة. اشترك في <b>{course.title}</b> علشان تفتح كل الدروس والمختبرات، وبعد اعتماد الطلب هتظهر في حسابك تلقائيًا.</p><a className="button button-primary" href={`/checkout?level=${levelId}`}>اشترك وافتح باقي المحتوى</a></section>}
        {sequenceLocked && !subscriptionLocked && <section className="panel gated-panel lesson-sequence-note"><span className="lock-icon">🔒</span><p className="eyebrow">LESSON ORDER</p><h2>كمّل الدرس اللي قبله الأول</h2><p>نفّذ واجب الدرس السابق، جاوب الاختبار صح، وبعدها هيتفتح لك الدرس ده تلقائيًا.</p></section>}
        {!allowed && !lessonLocked && <div className="lesson-paywall-note"><b>الدروس ١ و٢ للتجربة</b><span>باقي الدروس والمختبرات هتتفتح بعد اعتماد اشتراك المستوى.</span><a href={`/checkout?level=${levelId}`}>عرض الاشتراك ←</a></div>}
        {error && <p className="inline-error">{error}</p>}
        <section className="labs-section" id="virtual-labs">
          <div className="section-title compact"><div><p className="eyebrow">HANDS-ON / SIMULATED</p><h2>تطبيق عملي آمن</h2></div><span>{passedLabs}/{levelLabs.length} اجتياز</span></div>
          {!allowed
            ? <div className="panel lab-paywall"><b>المختبرات جزء من المحتوى المدفوع</b><p>اشترك في المستوى علشان تفتح المحاكاة وتحفظ نتائج التدريب على حسابك.</p><a className="button button-outline" href={`/checkout?level=${levelId}`}>اشترك في المستوى</a></div>
            : <>
          <div className="lab-selector">{levelLabs.map((item, index) => {
            const previousPassed = index === 0 || levelLabs.slice(0, index).every((labItem) => profile?.labProgress?.[labItem.id]?.status === "passed");
            const passed = profile?.labProgress?.[item.id]?.status === "passed";
            return <button disabled={!previousPassed} className={`${item.id === activeLabId ? "selected" : ""} ${passed ? "passed" : ""}`} key={item.id} onClick={() => setActiveLabId(item.id)}><span>{String(index + 1).padStart(2, "0")}</span>{item.title}{passed && " ✓"}{!previousPassed && " · مقفول"}</button>;
          })}</div>
          {activeLab && <LabSimulator key={activeLab.id} lab={activeLab} user={user} profile={profile} onProgress={() => {}} />}
            </>}
        </section>
      </div>
    </div>
  </main>;
}

function AdminPanel({ user, courses, lessons, labs, toast }) {
  const [tab, setTab] = useState("payments");
  const [payments, setPayments] = useState([]);
  const [users, setUsers] = useState([]);
  const [coupons, setCoupons] = useState([]);
  const [statusFilter, setStatusFilter] = useState("pending");
  const [levelFilter, setLevelFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [prices, setPrices] = useState({});
  const [editCollection, setEditCollection] = useState("lessons");
  const [editId, setEditId] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editText, setEditText] = useState("");
  const [addingContent, setAddingContent] = useState(false);
  const [newLevelId, setNewLevelId] = useState("level_1");
  const [newTitle, setNewTitle] = useState("");
  const [newText, setNewText] = useState("");
  const [newFlag, setNewFlag] = useState("FLAG{NEW_TRAINING_CHECK}");
  const [newCouponCode, setNewCouponCode] = useState("");
  const [newCouponType, setNewCouponType] = useState("percent");
  const [newCouponValue, setNewCouponValue] = useState("");
  const [seedBusy, setSeedBusy] = useState(false);
  const previousPending = useRef(null);

  useEffect(() => {
    if (!db || !isAdminUser(user)) return undefined;
    const stopPayments = watchAllPayments((items) => {
      const pendingCount = items.filter((item) => item.status === "pending").length;
      if (previousPending.current != null && pendingCount > previousPending.current) toast("وصل طلب دفع جديد للمراجعة.");
      previousPending.current = pendingCount;
      setPayments(items);
    });
    const stopUsers = watchAllUsers(setUsers);
    const stopCoupons = watchAllCoupons(setCoupons, (error) => setError(firebaseMessage(error)));
    return () => { stopPayments(); stopUsers(); stopCoupons(); };
  }, [user, toast]);

  const filteredPayments = useMemo(() => payments
    .filter((item) => statusFilter === "all" || item.status === statusFilter)
    .filter((item) => levelFilter === "all" || item.levelId === levelFilter)
    .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)), [payments, statusFilter, levelFilter]);
  const studentUsers = users.filter((item) => item.id !== user.uid);
  const filteredUsers = studentUsers.filter((item) => `${item.displayName || ""} ${item.email || ""}`.toLowerCase().includes(search.toLowerCase()));
  const contentItems = editCollection === "lessons" ? lessons : labs;
  const chosenContent = contentItems.find((item) => item.id === editId);
  const recentActiveUsers = studentUsers.filter((account) => {
    const lastActive = timestampMillis(account.lastActiveAt);
    return lastActive > 0 && Date.now() - lastActive <= 7 * 24 * 60 * 60 * 1000;
  }).length;
  const totalCompletedLessons = studentUsers.reduce((total, account) => total + lessons.filter((lesson) => isLessonProgressComplete(account.lessonProgress?.[lesson.id])).length, 0);
  const totalHomeworkCompleted = studentUsers.reduce((total, account) => total + lessons.filter((lesson) => account.lessonProgress?.[lesson.id]?.homeworkCompleted === true).length, 0);
  const totalQuizzesPassed = studentUsers.reduce((total, account) => total + lessons.filter((lesson) => account.lessonProgress?.[lesson.id]?.quizPassed === true).length, 0);
  const totalLabsPassed = studentUsers.reduce((total, account) => total + labs.filter((lab) => account.labProgress?.[lab.id]?.status === "passed").length, 0);
  const totalActivitySeconds = studentUsers.reduce((total, account) => total + Math.max(0, Number(account.activitySeconds) || 0), 0);
  const totalVisits = studentUsers.reduce((total, account) => total + Math.max(0, Number(account.visitCount) || 0), 0);
  const activeSubscriberCount = studentUsers.filter(hasPaidSubscription).length;
  const activeAccessCount = studentUsers.filter(hasStudentAccess).length;

  useEffect(() => {
    if (!chosenContent) return;
    setEditTitle(chosenContent.title || "");
    setEditText(editCollection === "lessons" ? chosenContent.objective || "" : chosenContent.instructions || "");
  }, [editId, editCollection, chosenContent?.title, chosenContent?.objective, chosenContent?.instructions]);

  async function seed() {
    setSeedBusy(true); setError("");
    try { await seedAcademyIfNeeded(); toast("اتأكدت بيانات المنهج، الموجود محفوظ من غير تكرار."); }
    catch (err) { setError(firebaseMessage(err)); }
    finally { setSeedBusy(false); }
  }
  async function paymentAction(payment, decision) {
    setBusyId(payment.id); setError("");
    try { await decidePayment(payment.id, decision, user.email); toast(decision === "approved" ? "تم اعتماد الطلب وفتح المستوى." : "تم رفض طلب الدفع."); }
    catch (err) { setError(firebaseMessage(err)); }
    finally { setBusyId(""); }
  }
  async function accessAction(account, levelId, grant) {
    setBusyId(`${account.id}-${levelId}`); setError("");
    try { await setLevelAccess(account.id, levelId, grant); toast(grant ? "تم منح الوصول." : "تم سحب الوصول."); }
    catch (err) { setError(firebaseMessage(err)); }
    finally { setBusyId(""); }
  }
  async function suspensionAction(account) {
    const suspended = account.suspended !== true;
    setBusyId(`${account.id}-suspended`); setError("");
    try { await setAccountSuspended(account.id, suspended); toast(suspended ? "تم إيقاف الحساب عن استخدام المنصة." : "تمت إعادة تفعيل الحساب."); }
    catch (err) { setError(firebaseMessage(err)); }
    finally { setBusyId(""); }
  }
  async function couponAction(event) {
    event.preventDefault();
    const code = newCouponCode.trim().toUpperCase();
    const value = Number(newCouponValue);
    if (!/^[A-Z0-9_-]{3,24}$/.test(code)) { setError("كود الكوبون لازم يكون من ٣ إلى ٢٤ حرف أو رقم."); return; }
    if (!Number.isInteger(value) || value <= 0 || (newCouponType === "percent" && value > 90)) {
      setError(newCouponType === "percent" ? "نسبة الخصم لازم تكون رقم صحيح من ١ إلى ٩٠٪." : "قيمة الخصم لازم تكون رقمًا صحيحًا أكبر من صفر.");
      return;
    }
    setBusyId("create-coupon"); setError("");
    try {
      await createCoupon(code, newCouponType, value);
      setNewCouponCode(""); setNewCouponValue("");
      toast(`اتعمل كوبون ${code}.`);
    } catch (err) { setError(firebaseMessage(err)); }
    finally { setBusyId(""); }
  }
  async function couponToggle(coupon) {
    setBusyId(`coupon-${coupon.id}`); setError("");
    try { await setCouponActive(coupon.id, coupon.active !== true); toast(coupon.active ? "تم إيقاف الكوبون." : "تم تفعيل الكوبون."); }
    catch (err) { setError(firebaseMessage(err)); }
    finally { setBusyId(""); }
  }
  async function resetAttempts(account) {
    setBusyId(account.id); setError("");
    try { await resetStudentLabAttempts(account.id); toast("اتمسحت محاولات المختبرات للحساب."); }
    catch (err) { setError(firebaseMessage(err)); }
    finally { setBusyId(""); }
  }
  async function changePrice(courseId) {
    const raw = prices[courseId];
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount <= 0) { setError("السعر لازم يكون رقم أكبر من صفر."); return; }
    setBusyId(courseId); setError("");
    try { await saveCoursePrice(courseId, amount); toast("اتحفظ السعر."); }
    catch (err) { setError(firebaseMessage(err)); }
    finally { setBusyId(""); }
  }
  async function saveContent(event) {
    event.preventDefault();
    if (!chosenContent || !editTitle.trim() || !editText.trim()) return;
    setBusyId(editId); setError("");
    const patch = editCollection === "lessons"
      ? { title: editTitle.trim(), objective: editText.trim() }
      : { title: editTitle.trim(), instructions: editText.trim() };
    try { await saveEditableContent(editCollection, editId, patch); toast("اتحفظ تعديل المحتوى."); }
    catch (err) { setError(firebaseMessage(err)); }
    finally { setBusyId(""); }
  }
  async function addContent(event) {
    event.preventDefault();
    if (!newTitle.trim() || !newText.trim()) return;
    setBusyId("create-content"); setError("");
    try {
      const currentItems = (editCollection === "lessons" ? lessons : labs).filter((item) => item.levelId === newLevelId);
      const order = currentItems.reduce((highest, item) => Math.max(highest, Number(item.order) || 0), 0) + 1;
      const content = editCollection === "lessons"
        ? {
          levelId: newLevelId, order, title: newTitle.trim(), objective: newText.trim(),
          theory: ["ابدأ بتعريف الفكرة والمصطلحات، ثم اربطها بمثال تدريبي آمن."],
          terms: [], snippet: "", snippetLabel: "", takeaway: "التزم بالمحاكاة والأنظمة المصرح بها فقط."
        }
        : {
          levelId: newLevelId, order, title: newTitle.trim(), objective: newText.trim(),
          instructions: newText.trim(), files: { "/lab/readme.txt": "مختبر محاكاة محلي. البيانات غير حقيقية." },
          expectedFlag: newFlag.trim(), successText: "تم اجتياز التحقق التدريبي."
        };
      const result = await createEditableContent(editCollection, content);
      setEditId(result.id); setAddingContent(false); setNewTitle(""); setNewText("");
      toast("اتضاف العنصر للمحتوى.");
    } catch (err) { setError(firebaseMessage(err)); }
    finally { setBusyId(""); }
  }

  if (!user) return <main className="page-wrap narrow"><div className="panel gated-panel"><h1>دخول المشرف مطلوب</h1><p>سجّل الدخول بحساب {ADMIN_EMAIL} الموثّق علشان تفتح لوحة الإدارة.</p></div></main>;
  if (!isAdminUser(user)) return <main className="page-wrap narrow"><div className="panel gated-panel"><h1>الوصول مرفوض</h1><p>لوحة الإدارة متاحة لحساب المشرف فقط.</p><a href="/courses" className="button button-outline">العودة للمستويات</a></div></main>;
  return <main className="admin-wrap">
    <div className="admin-heading"><div><p className="eyebrow">CYBERFORGE / CONTROL ROOM</p><h1>لوحة إدارة الأكاديمية</h1><p>إدارة الطلبات والحسابات والمحتوى من حساب المشرف الموثّق.</p></div><div className="admin-identity"><span className="online-dot" />{user.email}{!user.emailVerified && <b>البريد غير موثّق</b>}</div></div>
    {!user.emailVerified && <div className="inline-warning admin-warning">أكد بريد المشرف أولًا. قواعد Firestore تمنع أي تعديل إداري قبل التحقق من البريد.</div>}
    <div className="admin-tabs" role="tablist">
      {[["overview", "نظرة عامة"], ["payments", "المدفوعات", payments.filter((item) => item.status === "pending").length], ["accounts", "الطلاب"], ["coupons", "كوبونات الخصم"], ["curriculum", "المناهج والأسعار"]].map(([id, title, count]) => <button role="tab" aria-selected={tab === id} className={tab === id ? "selected" : ""} key={id} onClick={() => setTab(id)}>{title}{count > 0 && <i>{count}</i>}</button>)}
    </div>
    {error && <div className="inline-error admin-error" role="alert">{error}</div>}
    {tab === "overview" && <section className="admin-section">
      <div className="admin-section-head"><div><p className="eyebrow">STUDENT ANALYTICS</p><h2>ملخص الأكاديمية</h2></div><span className="muted">نشاط التصفح تقريبي ويُحسب لما تبويب المنصة ظاهر.</span></div>
      <div className="dashboard-grid">
        {[
          ["إجمالي الطلاب", studentUsers.length, "حساب مسجل"],
          ["اشتراكات مدفوعة", activeSubscriberCount, "لها طلب دفع معتمد"],
          ["وصول مفتوح", activeAccessCount, "يشمل المنح الإدارية"],
          ["نشط آخر ٧ أيام", recentActiveUsers, "حسب آخر نشاط محفوظ"],
          ["طلبات معلقة", payments.filter((item) => item.status === "pending").length, "تحتاج مراجعة"],
          ["إنجازات الدروس", totalCompletedLessons, "درس مكتمل"],
          ["الواجبات", totalHomeworkCompleted, "واجب تم تأكيده"],
          ["الاختبارات", totalQuizzesPassed, "اختبار ناجح"],
          ["المختبرات", totalLabsPassed, "محاكاة مجتازة"],
          ["وقت التعلّم", formatDuration(totalActivitySeconds), "مجموع تقريبي"],
          ["زيارات الصفحات", totalVisits, "من حسابات الطلاب"],
          ["كوبونات فعّالة", coupons.filter((item) => item.active === true).length, "كود خصم شغّال"]
        ].map(([label, value, detail]) => <article className="dashboard-card panel" key={label}><span>{label}</span><strong>{value}</strong><small>{detail}</small></article>)}
      </div>
      <div className="safe-note">البيانات المعروضة خاصة بمتابعة التعلّم، ووقت النشاط تقديري على جهاز الطالب وليس سجلًا دقيقًا أو وسيلة لمراقبة محتوى جهازه.</div>
    </section>}
    {tab === "payments" && <section className="admin-section">
      <div className="admin-section-head"><div><p className="eyebrow">MANUAL TRANSFER REVIEW</p><h2>طلبات الدفع</h2></div><button className="button button-outline" onClick={seed} disabled={seedBusy}>{seedBusy ? "جاري الفحص..." : "تهيئة المنهج الأولي"}</button></div>
      <div className="filter-row"><div className="segmented">{[["pending", "معلقة"], ["approved", "معتمدة"], ["rejected", "مرفوضة"], ["all", "الكل"]].map(([id, title]) => <button className={statusFilter === id ? "selected" : ""} onClick={() => setStatusFilter(id)} key={id}>{title}</button>)}</div><select value={levelFilter} onChange={(event) => setLevelFilter(event.target.value)}><option value="all">كل المستويات</option>{seedCourses.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></div>
      {filteredPayments.length === 0 ? <div className="empty-panel">مفيش طلبات بالحالة دي لحد دلوقتي.</div> : <div className="payment-list">{filteredPayments.map((item) => <article className="payment-row panel" key={item.id}>
        <div className="payment-row-head"><div><span className={`status-pill status-${item.status}`}>{paymentStatus(item.status)}</span><h3>{item.userName || "متعلم"}</h3><p>{item.userEmail}</p></div><strong>{money(item.amount)}</strong></div>
        <div className="payment-details"><div><small>الباقة</small><b>{levelName(item.levelId)}</b></div><div><small>المستويات المطلوبة</small><b>{(item.selectedLevels || [item.levelId]).map(levelName).join("، ")}</b></div><div><small>المبلغ قبل الخصم</small><b>{money(item.baseAmount ?? item.amount)}</b></div><div><small>الكوبون / الخصم</small><b>{item.couponCode ? `${item.couponCode} · ${money(item.discountAmount || 0)}` : "بدون كوبون"}</b></div><div><small>رقم المرسل / IPA</small><b dir="ltr">{item.senderInfo}</b></div><div><small>مرجع التحويل</small><b>{item.referenceNote || "—"}</b></div><div><small>تاريخ الطلب</small><b>{formatDate(item.createdAt)}</b></div></div>
        {item.status === "pending" && <div className="row-actions"><button className="button button-primary" disabled={busyId === item.id || !user.emailVerified} onClick={() => paymentAction(item, "approved")}>✓ تأكيد وتفعيل الدراسة</button><button className="button button-danger" disabled={busyId === item.id || !user.emailVerified} onClick={() => paymentAction(item, "rejected")}>رفض الطلب</button></div>}
      </article>)}</div>}
    </section>}
    {tab === "accounts" && <section className="admin-section">
      <div className="admin-section-head"><div><p className="eyebrow">ACCOUNT & SUBSCRIPTION CONTROL</p><h2>الطلاب والاشتراكات</h2></div><input className="search-input" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ابحث بالاسم أو البريد" /></div>
      <div className="accounts-summary"><b>{filteredUsers.length}</b><span>طالب</span><span className="muted">الطالب يسجل حسابه بنفسه، وبعدها تقدر تمنحه المستويات أو توقف وصوله من هنا.</span></div>
      <div className="account-list">{filteredUsers.map((account) => {
        const completedLessons = lessons.filter((lesson) => isLessonProgressComplete(account.lessonProgress?.[lesson.id]));
        const completedHomework = lessons.filter((lesson) => account.lessonProgress?.[lesson.id]?.homeworkCompleted === true);
        const passedQuizzes = lessons.filter((lesson) => account.lessonProgress?.[lesson.id]?.quizPassed === true);
        const passedLabs = labs.filter((lab) => account.labProgress?.[lab.id]?.status === "passed");
        const isSuspended = account.suspended === true;
        return <article className={`account-row panel ${isSuspended ? "account-suspended" : ""}`} key={account.id}>
          <div className="account-identity"><span className="account-avatar">{(account.displayName || account.email || "?").slice(0, 1).toUpperCase()}</span><div><h3>{account.displayName || "بدون اسم"}</h3><p>{account.email}</p><small>انضم {formatDate(account.createdAt)} · {completedLessons.length} درس · {passedLabs.length} مختبر مجتاز</small></div></div>
          <div className="account-state"><span className={`status-pill ${isSuspended ? "status-rejected" : hasStudentAccess(account) ? "status-approved" : ""}`}>{isSuspended ? "الحساب موقوف" : hasPaidSubscription(account) ? "اشتراك مدفوع" : hasStudentAccess(account) ? "منحة إدارية" : "تسجيل مجاني"}</span><small>{(account.unlockedLevels || []).filter((id) => id.startsWith("level_")).map((id) => levelName(id)).join("، ") || "لا توجد مستويات مفتوحة"}</small></div>
          <div className="grant-controls">{seedCourses.filter((course) => course.id.startsWith("level_")).map((course) => {
            const hasAccess = isUnlocked(account, course.id);
            const key = `${account.id}-${course.id}`;
            return <button key={key} className={`grant-toggle ${hasAccess ? "granted" : ""}`} disabled={busyId === key || !user.emailVerified} onClick={() => accessAction(account, course.id, !hasAccess)}><span>{hasAccess ? "✓" : "+"}</span>{course.number} {hasAccess ? "مفتوح" : "منح"}</button>;
          })}</div>
          <div className="account-actions">
            <button className={`button ${isSuspended ? "button-outline" : "button-danger"}`} disabled={busyId === `${account.id}-suspended` || !user.emailVerified} onClick={() => suspensionAction(account)}>{isSuspended ? "إعادة تفعيل الحساب" : "إيقاف الحساب"}</button>
            <button className="button button-quiet reset-button" disabled={busyId === account.id || !user.emailVerified} onClick={() => resetAttempts(account)}>إعادة محاولات المختبر</button>
          </div>
          <details className="account-details">
            <summary>التفاعل والواجبات والإنجازات</summary>
            <div className="student-activity-grid">
              <div><small>إجمالي وقت النشاط التقريبي</small><b>{formatDuration(account.activitySeconds)}</b></div>
              <div><small>آخر نشاط</small><b>{formatDate(account.lastActiveAt)}</b></div>
              <div><small>زيارات الصفحات</small><b>{Number(account.visitCount || 0)}</b></div>
              <div><small>آخر صفحة</small><b dir="ltr">{account.lastActivePage || "—"}</b></div>
              <div><small>واجبات مكتملة</small><b>{completedHomework.length} / {lessons.length}</b></div>
              <div><small>اختبارات ناجحة</small><b>{passedQuizzes.length} / {lessons.length}</b></div>
            </div>
            <div className="student-progress-list">
              {lessons.map((lesson) => {
                const progress = account.lessonProgress?.[lesson.id] || {};
                return <div key={lesson.id}><span>{lesson.title}</span><small>{progress.homeworkCompleted ? "الواجب ✓" : "الواجب —"} · {progress.quizPassed ? "الاختبار ✓" : "الاختبار —"} · {isLessonProgressComplete(progress) ? "الدرس مكتمل" : "غير مكتمل"}</small></div>;
              })}
              {labs.map((lab) => <div key={lab.id}><span>{lab.title}</span><small>{account.labProgress?.[lab.id]?.status === "passed" ? "المختبر مجتاز ✓" : "لم يجتز بعد"}</small></div>)}
            </div>
          </details>
        </article>;
      })}</div>
    </section>}
    {tab === "coupons" && <section className="admin-section">
      <div className="admin-section-head"><div><p className="eyebrow">DISCOUNT CODE CONTROL</p><h2>كوبونات الخصم</h2></div><span className="muted">الكوبون يُراجع داخل Firestore وقت إنشاء طلب الدفع.</span></div>
      <form className="coupon-admin-form panel" onSubmit={couponAction}>
        <label>كود الخصم<input value={newCouponCode} onChange={(event) => setNewCouponCode(event.target.value.toUpperCase())} maxLength="24" pattern="[A-Z0-9_-]{3,24}" placeholder="WELCOME10" required /></label>
        <label>نوع الخصم<select value={newCouponType} onChange={(event) => setNewCouponType(event.target.value)}><option value="percent">نسبة مئوية</option><option value="fixed">مبلغ ثابت بالجنيه</option></select></label>
        <label>{newCouponType === "percent" ? "النسبة (١–٩٠٪)" : "قيمة الخصم بالجنيه"}<input type="number" min="1" max={newCouponType === "percent" ? "90" : undefined} step="1" value={newCouponValue} onChange={(event) => setNewCouponValue(event.target.value)} required /></label>
        <button className="button button-primary" disabled={busyId === "create-coupon" || !user.emailVerified}>{busyId === "create-coupon" ? "جاري الإنشاء..." : "إنشاء كوبون"}</button>
      </form>
      <p className="muted coupon-policy">الكود غير محدود بعدد استخدامات أو بتاريخ انتهاء؛ تقدر توقفه في أي وقت. إنشاء حساب الطالب بيتم بالتسجيل الذاتي، واللوحة تدير وصول الحسابات الموجودة.</p>
      {coupons.length === 0 ? <div className="empty-panel">لسه مفيش كوبونات. أنشئ أول كود خصم من النموذج.</div> : <div className="coupon-list">
        {[...coupons].sort((a, b) => a.code.localeCompare(b.code)).map((item) => {
          const used = payments.filter((payment) => payment.couponCode === item.code);
          const approved = used.filter((payment) => payment.status === "approved").length;
          return <article className="coupon-row panel" key={item.id}>
            <div><p className="eyebrow">COUPON CODE</p><h3 dir="ltr">{item.code}</h3><small>{item.type === "percent" ? `${item.value}% خصم` : `${money(item.value)} خصم ثابت`}</small></div>
            <div><small>طلبات استخدمت الكود</small><b>{used.length}</b></div>
            <div><small>طلبات مدفوعة ومعتمدة</small><b>{approved}</b></div>
            <span className={`status-pill ${item.active ? "status-approved" : "status-rejected"}`}>{item.active ? "فعال" : "متوقف"}</span>
            <button className={`button ${item.active ? "button-danger" : "button-outline"}`} disabled={busyId === `coupon-${item.id}` || !user.emailVerified} onClick={() => couponToggle(item)}>{item.active ? "إيقاف" : "إعادة تفعيل"}</button>
          </article>;
        })}
      </div>}
    </section>}
    {tab === "curriculum" && <section className="admin-section curriculum-admin">
      <div className="admin-section-head"><div><p className="eyebrow">CURRICULUM CONFIGURATION</p><h2>إدارة المستويات والأسعار</h2></div><button className="button button-outline" onClick={seed} disabled={seedBusy}>{seedBusy ? "جاري التهيئة..." : "إنشاء البيانات الأولية"}</button></div>
      <p className="muted">الأسعار الافتراضية: المستوى الواحد ٢٥٠ ج.م، اختيار مستويين ٤٠٠ ج.م، والمستويات الثلاثة ٦٠٠ ج.م. يمكن تعديل أسعار المنتجات إداريًا؛ التغيير لا يعدّل الطلبات السابقة.</p>
      <div className="price-grid">{courses.filter((course) => course.id.startsWith("level_") || course.id === "bundle_2" || course.id === "bundle_all").map((course) => <article className="price-card panel" key={course.id}><p className="eyebrow">{course.subtitle}</p><h3>{course.title}</h3><label>السعر بالجنيه المصري<input type="number" min="1" step="1" value={prices[course.id] ?? course.priceEgp ?? ""} onChange={(event) => setPrices({ ...prices, [course.id]: event.target.value })} placeholder="اكتب السعر" /></label><button className="button button-primary button-full" disabled={!user.emailVerified || busyId === course.id} onClick={() => changePrice(course.id)}>حفظ السعر</button></article>)}</div>
      <div className="content-editor panel"><div className="admin-section-head"><div><p className="eyebrow">CONTENT EDITOR</p><h3>تحرير درس أو تحدي مختبر</h3></div><div className="editor-selects"><select value={editCollection} onChange={(event) => { setEditCollection(event.target.value); setEditId(""); setAddingContent(false); }}><option value="lessons">الدروس</option><option value="labs">المختبرات</option></select><select value={editId} onChange={(event) => { setEditId(event.target.value); setAddingContent(false); }}><option value="">اختار محتوى للتعديل</option>{contentItems.map((item) => <option key={item.id} value={item.id}>{levelName(item.levelId)} — {item.title}</option>)}</select><button className="button button-outline" onClick={() => { setAddingContent((value) => !value); setEditId(""); }} type="button">إضافة {editCollection === "lessons" ? "درس" : "مختبر"}</button></div></div>
        {addingContent && <form className="stack-form content-create-form" onSubmit={addContent}>
          <label>المستوى<select value={newLevelId} onChange={(event) => setNewLevelId(event.target.value)}>{seedCourses.filter((course) => course.id.startsWith("level_")).map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}</select></label>
          <label>العنوان<input value={newTitle} onChange={(event) => setNewTitle(event.target.value)} maxLength="120" required /></label>
          <label>{editCollection === "lessons" ? "هدف الدرس" : "وصف وتعليمات التحدي"}<textarea value={newText} onChange={(event) => setNewText(event.target.value)} rows="3" maxLength="2000" required /></label>
          {editCollection === "labs" && <label>رمز التحقق<input value={newFlag} onChange={(event) => setNewFlag(event.target.value)} maxLength="80" required /></label>}
          <button className="button button-primary" disabled={!user.emailVerified || busyId === "create-content"}>{busyId === "create-content" ? "جاري الإضافة..." : "إنشاء المحتوى"}</button>
        </form>}
        {chosenContent ? <form className="stack-form" onSubmit={saveContent}><label>العنوان<input value={editTitle} onChange={(event) => setEditTitle(event.target.value)} maxLength="120" required /></label><label>{editCollection === "lessons" ? "هدف الدرس" : "تعليمات المختبر"}<textarea value={editText} onChange={(event) => setEditText(event.target.value)} rows="4" maxLength="2000" required /></label><button className="button button-primary" disabled={!user.emailVerified || busyId === editId}>حفظ التعديل</button></form> : !addingContent && <p className="muted">اختار عنصرًا لبدء التعديل. يظل محتوى الشرح الكامل الأصلي محفوظًا.</p>}
      </div>
      <div className="safe-note">لا يتم إنشاء حسابات أو كلمات مرور من لوحة الإدارة. تفعيل الإدارة قائم على حساب Firebase موثّق، والقواعد يجب نشرها قبل استقبال طلبات حقيقية.</div>
    </section>}
  </main>;
}

function App() {
  const page = routeFor(window.location.pathname);
  const { user, profile, authReady, consentStatus, consentError, accountSuspended } = useAccount();
  const siteAccessGranted = canStartLesson(user, consentStatus) && Boolean(profile) && profile?.suspended !== true;
  const { courses, lessons, labs } = useAcademyData(siteAccessGranted);
  const [authOpen, setAuthOpen] = useState(false);
  const [toastText, setToastText] = useState("");
  const toast = useCallback((message) => { setToastText(message); window.setTimeout(() => setToastText(""), 3200); }, []);
  const levelId = window.location.pathname.split("/")[2];

  useEffect(() => {
    if (!siteAccessGranted) {
      document.body.classList.add("site-auth-checking");
      return undefined;
    }
    if (page === "site-home") {
      let active = true;
      import("../app.js").then(() => {
        if (active) document.body.classList.remove("site-auth-checking");
      }).catch((error) => console.error("Could not load the home page.", error));
      return () => { active = false; };
    }
    document.body.classList.remove("site-auth-checking");
    return undefined;
  }, [page, siteAccessGranted]);

  useEffect(() => {
    if (!user || !profile || isAdminUser(user) || consentStatus !== "accepted" || !db || profile.suspended === true) return undefined;
    let lastFlush = Date.now();
    const record = (seconds, countVisit = false) => {
      recordStudentActivity(user.uid, Math.min(60, Math.max(0, seconds)), window.location.pathname, countVisit)
        .catch((error) => console.error("Could not save learning activity.", error));
    };
    const flushVisibleTime = () => {
      const now = Date.now();
      const seconds = Math.min(60, Math.floor((now - lastFlush) / 1000));
      lastFlush = now;
      if (seconds > 0) record(seconds);
    };
    record(0, true);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") flushVisibleTime();
      else lastFlush = Date.now();
    }, 60_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushVisibleTime();
      else lastFlush = Date.now();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [user, consentStatus, profile?.id, profile?.suspended]);

  useEffect(() => {
    if (isAdminUser(user) && user.emailVerified && consentStatus === "accepted" && db) {
      seedAcademyIfNeeded().catch((error) => console.error("Initial academy seed failed.", error));
    }
  }, [user, consentStatus]);

  if (!authReady) return <div className="academy-app"><section className="panel loading-panel" role="status">بنتأكد من حسابك...</section></div>;
  if (!user && accountSuspended) return <div className="academy-app"><section className="auth-modal panel" role="alert"><p className="eyebrow">ACCOUNT ACCESS PAUSED</p><h2>الحساب موقوف مؤقتًا</h2><p className="muted">تم إيقاف الوصول للمنصة من الإدارة. تواصل مع فريق الأكاديمية لو محتاج مراجعة القرار.</p></section></div>;
  if (!user) return <div className="academy-app"><AuthForm user={user} onClose={() => {}} toast={toast} required /></div>;
  if (consentStatus === "unavailable") return <div className="academy-app"><section className="auth-modal panel" role="alert"><p className="eyebrow">ACCOUNT VERIFICATION REQUIRED</p><h2>مش قادرين نتحقق من حسابك</h2><p className="muted">إعدادات Firebase مش متاحة دلوقتي. مش هنفتح محتوى الموقع لحد ما نقدر نتحقق من تسجيل الدخول والموافقة.</p><button className="button button-quiet" onClick={() => signOut(auth)}>تسجيل خروج</button></section></div>;
  if (consentStatus !== "accepted") return <div className="academy-app"><EthicsConsentGate user={user} status={consentStatus} error={consentError} toast={toast} /></div>;
  if (!profile || profile.suspended === true) return <div className="academy-app"><section className="panel loading-panel" role="status">{profile?.suspended ? "الحساب موقوف مؤقتًا. تواصل مع إدارة الأكاديمية." : "بنتحقق من ملف الطالب..."}</section></div>;
  if (page === "site-home") return null;
  if (page === "not-found") return <div className="academy-app"><AppHeader user={user} openAuth={() => setAuthOpen(true)} /><main className="page-wrap"><div className="panel"><h1>الصفحة مش موجودة</h1><a href="/courses">روح للمستويات</a></div></main></div>;

  return <div className="academy-app">
    <AppHeader user={user} openAuth={() => setAuthOpen(true)} />
    {!firebaseConfigured && <div className="config-banner">وضع المعاينة: محتوى المنهج والمختبرات ظاهر، لكن تسجيل الدخول والدفع والحفظ يحتاج إعداد Firebase في <code>.env</code>.</div>}
    {page === "courses" && <CourseCatalog courses={courses} lessons={lessons} labs={labs} profile={profile} user={user} />}
    {page === "checkout" && <Checkout courses={courses} user={user} profile={profile} authReady={authReady} openAuth={() => setAuthOpen(true)} toast={toast} />}
    {page === "learn" && <LearningWorkspace key={levelId} levelId={levelId} courses={courses} lessons={lessons} labs={labs} user={user} profile={profile} authReady={authReady} consentStatus={consentStatus} openAuth={() => setAuthOpen(true)} />}
    {page === "admin" && <AdminPanel user={user} courses={courses} lessons={lessons} labs={labs} toast={toast} />}
    <footer className="academy-footer"><span>CYBERFORGE ACADEMY <i>·</i> منصة تعلم دفاعية</span><span>كل الأوامر والبيانات في المختبرات افتراضية محلية.</span><a href="/#paths">المنهج التعليمي الأصلي</a></footer>
    {authOpen && <AuthForm user={user} onClose={() => setAuthOpen(false)} toast={toast} />}
    <EthicsConsentGate user={user} status={consentStatus} error={consentError} toast={toast} />
    {toastText && <div className="toast-message" role="status">{toastText}</div>}
  </div>;
}

function authMessage(error) {
  const known = {
    "auth/email-already-in-use": "البريد ده عليه حساب بالفعل. اختار «دخول» بدل إنشاء حساب.",
    "auth/invalid-email": "اكتب بريد إلكتروني صحيح.",
    "auth/invalid-credential": "البريد أو كلمة المرور مش صحيحين.",
    "auth/user-not-found": "مفيش حساب بالبريد ده. اختار «إنشاء حساب» لو دي أول مرة.",
    "auth/wrong-password": "كلمة المرور مش صحيحة.",
    "auth/weak-password": "اختار كلمة مرور أقوى، ٨ أحرف على الأقل.",
    "auth/operation-not-allowed": "مزود الدخول ده مش متفعّل في Firebase Authentication.",
    "auth/too-many-requests": "محاولات كتير حصلت. استنى شوية وجرب تاني.",
    "auth/network-request-failed": "الاتصال بخدمة تسجيل الدخول فشل. راجع الإنترنت وحاول تاني.",
    "auth/popup-closed-by-user": "اتقفل تسجيل الدخول قبل ما يكتمل.",
    "auth/popup-blocked": "المتصفح منع نافذة Google. اسمح بالنوافذ المنبثقة للموقع وحاول تاني.",
    "auth/unauthorized-domain": "الدومين الحالي مش مضاف ضمن Authorized domains في إعدادات Firebase Authentication.",
    "auth/cancelled-popup-request": "في نافذة دخول تانية مفتوحة بالفعل."
  };
  return known[error.code] || error.message || "تعذر إكمال العملية.";
}
function firebaseMessage(error) {
  if (error.code === "permission-denied") return "الصلاحية مرفوضة من قواعد Firestore. راجع تسجيل الدخول وقواعد المشروع.";
  if (error.code === "unavailable") return "خدمة Firebase غير متاحة مؤقتًا. حاول بعد شوية.";
  return error.message || "حصل خطأ غير متوقع.";
}
function paymentStatus(status) {
  return ({ pending: "معلق", approved: "معتمد", rejected: "مرفوض" })[status] || status;
}
function formatDate(value) {
  if (!value) return "—";
  const date = value.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("ar-EG", { dateStyle: "medium", timeStyle: "short" }).format(date);
}
function timestampMillis(value) {
  if (!value) return 0;
  const date = value.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? 0 : date.getTime();
}
function formatDuration(value) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? `${hours} س ${minutes} د` : `${minutes} دقيقة`;
}
function hasStudentAccess(account) {
  return ["level_1", "level_2", "level_3"].some((levelId) =>
    account?.unlockedLevels?.includes(levelId) || account?.subscriptions?.[levelId]?.active === true
  );
}
function hasPaidSubscription(account) {
  return Object.values(account?.subscriptions || {}).some((subscription) =>
    subscription?.active === true && !subscription.grantedManually && Boolean(subscription.paymentId)
  );
}

export default App;
