"use strict";

// MONITORING TJ-1060B — aplikasi terpisah dari Folder Glue.
// Akun/profiles memakai project Supabase yang sama, tetapi data laporan
// memakai tabel tj_reports / tj_reject_causes / tj_report_photos,
// tj_menu_records untuk riwayat Settingan/Cetakan/Foil terpisah, dan
// bucket privat tj-report-photos. Data Folder Glue tidak disentuh.

const $ = (id) => document.getElementById(id);
const PRESET_CAUSES = [
  "Foil tidak menempel",
  "Foil mengelupas",
  "Hasil buram / tidak rata",
  "Register geser",
  "Sobek / rusak",
  "Kotor",
  "Lainnya",
];
const MAX_PHOTOS = 10;
const TABS = ["settingan", "operator", "cetakan", "foil"];

let supabaseClient = null;
let currentUser = null;
let profile = null;
let reports = [];
let menuRecords = [];
let historyFilter = "all";
let editingMenuRecord = null; // {id, record_type, client_request_id}
let menuSaving = false;
let causes = [];
let photos = []; // metadata + signedUrl
let selectedShift = "pagi";
let activeTab = "settingan";
let draftPhotos = []; // {blob, url, uploaded}
let modalPhotos = [];
let modalIndex = 0;
let allProfiles = [];
let recoveryMode = false;
let hasNextAdditional = false;
let rejectDetails = [{ name: "", qty: 0 }];
let saving = false;
let clientRequestId = newClientRequestId();
let savedLock = false; // anti-spam: tombol simpan dikunci setelah tersimpan
const menuSavedLocks = new Set();
let loadInFlight = null;
let sessionHandling = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
function fmtNum(n) {
  return Number(n || 0).toLocaleString("id-ID");
}
function parseNum(value) {
  return Number(String(value ?? "").replace(/\D/g, "")) || 0;
}
function formatNumberInput(el) {
  const caret = el.selectionStart == null ? el.value.length : el.selectionStart;
  const digitsBefore = el.value.slice(0, caret).replace(/\D/g, "").length;
  const digits = el.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  el.value = digits ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : "0";
  let pos = 0, seen = 0;
  while (pos < el.value.length && seen < digitsBefore) {
    if (/\d/.test(el.value[pos])) seen++;
    pos++;
  }
  try { el.setSelectionRange(pos, pos); } catch (_) {}
}
function newClientRequestId() {
  return crypto.randomUUID ? crypto.randomUUID() :
    "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = Math.random() * 16 | 0;
      return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
    });
}
function calcSisa(incoming, additional, good, reject) {
  return Number(incoming || 0) + Number(additional || 0) - Number(good || 0) - Number(reject || 0);
}
function calcFoilSisa(foilIncoming, foilUsed) {
  return Number(foilIncoming || 0) - Number(foilUsed || 0);
}
function reportStatus(sisa, nextAdditional) {
  return sisa === 0 && !nextAdditional ? "selesai" : "berjalan";
}
function fmtPct(good, reject) {
  const total = Number(good || 0) + Number(reject || 0);
  if (!total) return "0,00%";
  return ((Number(reject || 0) / total) * 100).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }) + "%";
}
function jakartaToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
function fmtDate(dateStr) {
  if (!dateStr) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(dateStr + "T12:00:00+07:00"));
}

// ---------- Jam WIB berjalan ----------
function tickClock() {
  const now = new Date();
  const tanggal = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(now);
  const jam = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(now).replaceAll(":", ".");
  $("clock").textContent = `${tanggal} — ${jam} WIB`;
}
setInterval(tickClock, 1000);
tickClock();

// PWA tetap bisa diinstal lewat menu browser (Chrome/Safari);
// manifest + service worker yang mengurusnya.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("service-worker.js").catch(() => {});
  });
}

// ---------- Menu atas: Settingan | Operator | Cetakan | Foil ----------
function showTab(name) {
  if (!TABS.includes(name)) return;
  activeTab = name;
  for (const tab of TABS) {
    $("panel-" + tab).classList.toggle("hidden", tab !== name);
  }
  document.querySelectorAll(".topMenuBtn").forEach((btn) =>
    btn.classList.toggle("active", btn.dataset.tab === name)
  );
}
document.querySelectorAll(".topMenuBtn").forEach((btn) =>
  btn.addEventListener("click", () => showTab(btn.dataset.tab))
);
document.querySelectorAll("[data-go]").forEach((btn) =>
  btn.addEventListener("click", () => {
    showTab(btn.dataset.go);
    $("panel-" + btn.dataset.go).scrollIntoView({ behavior: "smooth", block: "start" });
  })
);

// ---------- Email (operator daftar sendiri) ----------
function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}
function emailError(email) {
  if (!email) return "Isi email dulu.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return "Alamat email belum benar. Contoh: nama@email.com";
  }
  return "";
}
function appRedirectUrl() {
  return window.location.origin + window.location.pathname;
}
function authErrorText(error, fallback) {
  const message = String(error?.message || "").toLowerCase();
  if (message.includes("invalid login credentials")) {
    return "Email atau kata sandi salah. Periksa lagi, atau gunakan Lupa kata sandi.";
  }
  if (message.includes("email not confirmed")) {
    return "Email belum dikonfirmasi. Periksa kotak masuk email Anda, klik tautan konfirmasi, lalu masuk lagi.";
  }
  if (message.includes("already registered") || message.includes("already been registered")) {
    return "Email ini sudah terdaftar. Silakan masuk, atau gunakan Lupa kata sandi.";
  }
  if (message.includes("password")) {
    return "Kata sandi belum memenuhi syarat. Gunakan minimal 8 karakter.";
  }
  if (message.includes("rate limit") || message.includes("too many")) {
    return "Terlalu banyak percobaan. Tunggu sebentar, lalu coba lagi.";
  }
  return fallback;
}

// ---------- Konfigurasi ----------
function configReady() {
  const c = window.APP_CONFIG || {};
  return (
    typeof c.SUPABASE_URL === "string" &&
    c.SUPABASE_URL.startsWith("https://") &&
    !c.SUPABASE_URL.includes("ISI_") &&
    typeof c.SUPABASE_ANON_KEY === "string" &&
    c.SUPABASE_ANON_KEY.length > 20 &&
    !c.SUPABASE_ANON_KEY.includes("ISI_")
  );
}
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
function showLoginWithError(message) {
  showOnly("loginBox");
  if (message) $("loginError").textContent = message;
}

async function init() {
  renderRejectRows();
  renderRememberedGoods();
  setShift("pagi");
  setNextAdditional(false);
  showTab("settingan");
  $("fDate").value = jakartaToday();
  updateFormCalc();
  showOnly("loginBox");

  if (!configReady() || !window.supabase) {
    $("setupBox").classList.remove("hidden");
    showLoginWithError(
      "Aplikasi belum tersambung ke database. Periksa koneksi internet, lalu muat ulang halaman ini."
    );
    return;
  }
  try {
    supabaseClient = window.supabase.createClient(
      window.APP_CONFIG.SUPABASE_URL,
      window.APP_CONFIG.SUPABASE_ANON_KEY
    );
  } catch (_) {
    showLoginWithError(
      "Gagal menyambungkan aplikasi ke database. Periksa koneksi internet, lalu muat ulang halaman ini."
    );
    return;
  }

  if (window.location.hash.includes("type=recovery")) recoveryMode = true;
  supabaseClient.auth.onAuthStateChange(async (event, session) => {
    if (event === "PASSWORD_RECOVERY") recoveryMode = true;
    try {
      await withTimeout(handleSession(session), 10000);
    } catch (_) {
      if ($("appBox").classList.contains("hidden") &&
          $("pendingBox").classList.contains("hidden") &&
          $("recoveryBox").classList.contains("hidden")) {
        showLoginWithError(
          "Memeriksa sesi masuk terlalu lama. Periksa koneksi internet, lalu coba masuk lagi."
        );
      }
    }
  });
  try {
    const { data, error } = await withTimeout(supabaseClient.auth.getSession(), 8000);
    if (error) throw error;
    await withTimeout(handleSession(data.session), 10000);
  } catch (_) {
    if ($("appBox").classList.contains("hidden") &&
        $("pendingBox").classList.contains("hidden") &&
        $("recoveryBox").classList.contains("hidden")) {
      showLoginWithError(
        "Memeriksa sesi masuk gagal atau terlalu lama. Periksa koneksi internet, lalu coba masuk lagi."
      );
    }
  }
}

function showOnly(boxId) {
  for (const id of ["loginBox", "pendingBox", "recoveryBox", "appBox"]) {
    $(id).classList.toggle("hidden", id !== boxId);
  }
  $("topMenu").classList.toggle("hidden", boxId !== "appBox");
}
function clearReportData() {
  reports = [];
  menuRecords = [];
  causes = [];
  photos = [];
  allProfiles = [];
}

// Cache lokal per pengguna agar menu + riwayat langsung tampil saat
// aplikasi dibuka, lalu data terbaru dimuat di belakang. Cache hanya
// dibuat setelah akun terbukti approved, dikunci per user id, dan
// dibersihkan saat logout / akun tidak approved.
function cacheKey(userId) { return `monitoring-tj-1060b-v2:${userId}`; }
function readCache(userId) {
  try {
    const raw = localStorage.getItem(cacheKey(userId));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || data.profile?.id !== userId || data.profile?.status !== "approved") return null;
    return data;
  } catch (_) { return null; }
}
function writeCache() {
  if (!currentUser || profile?.status !== "approved") return;
  try {
    localStorage.setItem(cacheKey(currentUser.id), JSON.stringify({
      profile,
      reports,
      menuRecords,
      causes,
      photos: photos.map(({ signedUrl, ...rest }) => rest),
      savedAt: Date.now(),
    }));
  } catch (_) {}
}
function clearCache(userId) {
  try {
    if (userId) {
      localStorage.removeItem(cacheKey(userId));
      localStorage.removeItem(`monitoring-tj-1060b-v1:${userId}`);
    } else Object.keys(localStorage)
      .filter((k) => k.startsWith("monitoring-tj-1060b-v"))
      .forEach((k) => localStorage.removeItem(k));
  } catch (_) {}
}
function lockOperatorName() {
  const el = $("fOperator");
  if (!el || !profile) return;
  const admin = profile.role === "admin";
  el.readOnly = !admin;
  if (!$("editingId")?.value) el.value = profile.nama || "";
  const hint = $("operatorNameHint");
  if (hint) {
    hint.textContent = admin
      ? "Admin boleh mengganti nama operator di laporan ini. Operator biasa terkunci nama panggilannya sendiri."
      : "Nama panggilan terkunci sesuai akunmu, tidak bisa diganti nama orang lain.";
  }
}
function applyProfileUi() {
  showOnly("appBox");
  const admin = profile.role === "admin";
  $("userName").textContent = admin ? "Admin" : profile.nama;
  $("userRole").textContent = admin ? "" : "Operator";
  $("userRole").classList.toggle("hidden", admin);
  $("userEmail").textContent = "";
  $("userEmail").classList.add("hidden");
  $("adminPanel").classList.toggle("hidden", profile.role !== "admin");
  lockOperatorName();
  if (profile.role === "admin") refreshPushButton();
}
function showPending(title, text, userLine) {
  clearReportData();
  $("pendingTitle").textContent = title;
  $("pendingText").textContent = text;
  $("pendingUser").textContent = userLine || "";
  showOnly("pendingBox");
}

async function handleSession(session) {
  const userId = session?.user?.id || null;
  if (sessionHandling && sessionHandling.userId === userId) return sessionHandling.promise;
  const promise = handleSessionInner(session);
  sessionHandling = { userId, promise };
  try { await promise; } finally {
    if (sessionHandling?.promise === promise) sessionHandling = null;
  }
}

async function handleSessionInner(session) {
  const previousUserId = currentUser?.id || null;
  currentUser = session?.user || null;
  if (!currentUser) {
    if (previousUserId) clearCache(previousUserId);
    profile = null;
    recoveryMode = false;
    clearReportData();
    showOnly("loginBox");
    return;
  }
  if (recoveryMode) {
    showOnly("recoveryBox");
    return;
  }
  // Tampilkan dulu dari cache pengguna ini (bila pernah approved),
  // verifikasi profil + data terbaru berjalan di belakang.
  const cached = readCache(currentUser.id);
  if (cached) {
    profile = cached.profile;
    reports = cached.reports || [];
    menuRecords = cached.menuRecords || [];
    causes = cached.causes || [];
    photos = cached.photos || [];
    applyProfileUi();
    renderRememberedGoods();
    renderAll();
  }
  const { data, error } = await supabaseClient
    .from("profiles")
    .select("id,email,nama,role,status,shift_default,created_at")
    .eq("id", currentUser.id)
    .single();
  if (error || !data) {
    profile = null;
    clearCache(currentUser.id);
    showPending(
      "Menunggu persetujuan admin",
      "Akun Anda sudah terdaftar, tetapi profilnya belum siap/disujui admin. Anda belum bisa melihat data laporan atau foto. Hubungi admin, lalu ketuk Periksa lagi.",
      currentUser.email || ""
    );
    return;
  }
  profile = data;
  if (profile.status !== "approved") {
    clearCache(currentUser.id);
    showPending(
      profile.status === "rejected" ? "Akun belum disetujui admin" : "Menunggu persetujuan admin",
      profile.status === "rejected"
        ? "Akun Anda belum diaktifkan admin, jadi Anda belum bisa melihat data laporan atau foto. Hubungi admin bila ini keliru."
        : "Akun Anda sudah terdaftar, tetapi belum disetujui admin. Anda belum bisa melihat data laporan atau foto. Hubungi admin untuk meminta persetujuan, lalu ketuk Periksa lagi.",
      profile.nama +
        (profile.shift_default ? ` • Shift ${profile.shift_default}` : "")
    );
    return;
  }
  const firstShow = $("appBox").classList.contains("hidden");
  applyProfileUi();
  if (firstShow && profile.shift_default && !$("editingId").value) {
    setShift(profile.shift_default);
  }
  // Muat data di belakang; form yang sedang diisi tidak disentuh.
  loadData();
  if (profile.role === "admin") loadProfiles();
}

function showAuthPane(register) {
  $("loginPane").classList.toggle("hidden", register);
  $("registerPane").classList.toggle("hidden", !register);
  $("tabLogin").classList.toggle("active", !register);
  $("tabRegister").classList.toggle("active", register);
}
$("tabLogin").addEventListener("click", () => showAuthPane(false));
$("tabRegister").addEventListener("click", () => showAuthPane(true));

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("loginError").textContent = "";
  $("loginOk").textContent = "";
  const email = normalizeEmail($("loginEmail").value);
  $("loginEmail").value = email;
  const invalid = emailError(email);
  if (invalid) {
    $("loginError").textContent = invalid;
    $("loginEmail").focus();
    return;
  }
  const { error } = await supabaseClient.auth.signInWithPassword({
    email,
    password: $("loginPassword").value,
  });
  if (error) {
    $("loginError").textContent = authErrorText(
      error,
      "Gagal masuk. Periksa koneksi internet, lalu coba lagi."
    );
  }
});

$("registerForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("registerError").textContent = "";
  $("registerOk").textContent = "";
  const nama = $("registerName").value.trim();
  const email = normalizeEmail($("registerEmail").value);
  $("registerEmail").value = email;
  const shift = $("registerShift").value;
  const password = $("registerPassword").value;
  if (!nama) {
    $("registerError").textContent = "Isi nama panggilan dulu.";
    $("registerName").focus();
    return;
  }
  const invalid = emailError(email);
  if (invalid) {
    $("registerError").textContent = invalid;
    $("registerEmail").focus();
    return;
  }
  if (password.length < 8) {
    $("registerError").textContent = "Kata sandi minimal 8 karakter.";
    return;
  }
  if (password !== $("registerPasswordConfirm").value) {
    $("registerError").textContent = "Kata sandi dan ulangannya tidak sama.";
    return;
  }
  const { data, error } = await supabaseClient.auth.signUp({
    email,
    password,
    options: {
      data: { nama, shift_default: shift },
      emailRedirectTo: appRedirectUrl(),
    },
  });
  if (error) {
    $("registerError").textContent = authErrorText(
      error,
      "Gagal mendaftar. Periksa koneksi internet, lalu coba lagi."
    );
    return;
  }
  $("registerForm").reset();
  if (data.session) return; // layar menunggu persetujuan akan tampil
  showAuthPane(false);
  $("loginEmail").value = email;
  $("loginOk").textContent =
    "Pendaftaran diterima. Periksa email Anda dan klik tautan konfirmasi, lalu masuk di sini. Setelah itu akun Anda menunggu persetujuan admin sebelum bisa mengakses data.";
});

$("forgotForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const msg = $("forgotMsg");
  const email = normalizeEmail($("forgotEmail").value);
  $("forgotEmail").value = email;
  const invalid = emailError(email);
  msg.className = "error";
  if (invalid) {
    msg.textContent = invalid;
    return;
  }
  const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
    redirectTo: appRedirectUrl(),
  });
  if (error) {
    msg.textContent = authErrorText(
      error,
      "Gagal mengirim tautan. Periksa koneksi internet, lalu coba lagi."
    );
    return;
  }
  msg.className = "ok";
  msg.textContent =
    "Bila email itu terdaftar, tautan atur ulang kata sandi sudah dikirim. Periksa kotak masuk email Anda.";
});

$("pendingRecheckBtn").addEventListener("click", async () => {
  const { data } = await supabaseClient.auth.getSession();
  await handleSession(data.session);
});
$("pendingLogoutBtn").addEventListener("click", async () => {
  clearCache(currentUser?.id);
  await supabaseClient.auth.signOut();
});

$("recoveryForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const msg = $("recoveryMsg");
  const next = $("recoveryPassword").value;
  msg.className = "error";
  if (next.length < 8) {
    msg.textContent = "Kata sandi baru minimal 8 karakter.";
    return;
  }
  if (next !== $("recoveryPasswordConfirm").value) {
    msg.textContent = "Kata sandi baru dan ulangannya tidak sama.";
    return;
  }
  const { error } = await supabaseClient.auth.updateUser({ password: next });
  if (error) {
    msg.textContent = "Gagal menyimpan kata sandi baru. Minta tautan baru lewat Lupa kata sandi.";
    return;
  }
  recoveryMode = false;
  $("recoveryForm").reset();
  await supabaseClient.auth.signOut();
  showAuthPane(false);
  $("loginOk").textContent = "Kata sandi berhasil diganti. Silakan masuk dengan kata sandi baru.";
});

$("logoutBtn").addEventListener("click", async () => {
  clearCache(currentUser?.id);
  await supabaseClient.auth.signOut();
});
$("changePasswordForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const msg = $("changePasswordMsg");
  const next = $("newPassword").value;
  const confirm = $("confirmPassword").value;
  msg.className = "error";
  if (next.length < 8) {
    msg.textContent = "Kata sandi baru minimal 8 karakter.";
    return;
  }
  if (next !== confirm) {
    msg.textContent = "Kata sandi baru dan ulangannya tidak sama.";
    return;
  }
  const { error } = await supabaseClient.auth.updateUser({ password: next });
  if (error) {
    msg.textContent =
      "Gagal mengganti kata sandi. Coba lagi, atau gunakan Lupa kata sandi di layar Masuk.";
    return;
  }
  $("changePasswordForm").reset();
  msg.className = "ok";
  msg.textContent = "Kata sandi berhasil diganti. Gunakan kata sandi baru saat masuk berikutnya.";
});

// ---------- Muat data TJ (di belakang, form tidak disentuh) ----------
function normalizeReport(r) {
  const incoming = Number(r.incoming_qty || 0);
  const additional = Number(r.additional_qty || 0);
  const sisa = r.remaining_qty == null
    ? calcSisa(incoming, additional, r.good_qty, r.reject_qty)
    : Number(r.remaining_qty || 0);
  const foilIncoming = Number(r.foil_incoming_qty || 0);
  const foilUsed = Number(r.foil_used_qty || 0);
  const foilSisa = r.foil_remaining_qty == null
    ? calcFoilSisa(foilIncoming, foilUsed)
    : Number(r.foil_remaining_qty || 0);
  const nextAdditional = Boolean(r.has_next_additional);
  return {
    ...r,
    material_name: r.material_name || "",
    material_gsm: Number(r.material_gsm || 0),
    heater_temperature: Number(r.heater_temperature || 0),
    speed_smooth: Number(r.speed_smooth || 0),
    work_start: r.work_start || "",
    work_end: r.work_end || "",
    hasil_per_jam: Number(r.hasil_per_jam || 0),
    incoming_qty: incoming,
    additional_qty: additional,
    good_qty: Number(r.good_qty || 0),
    reject_qty: Number(r.reject_qty || 0),
    remaining_qty: sisa,
    has_next_additional: nextAdditional,
    status: r.status || reportStatus(sisa, nextAdditional),
    mold_name: r.mold_name || "",
    mold_size: r.mold_size || "",
    mold_qty: Number(r.mold_qty || 0),
    mold_material: r.mold_material || "",
    mold_condition: r.mold_condition || "",
    mold_condition_notes: r.mold_condition_notes || "",
    foil_size: r.foil_size || "",
    foil_qty: r.foil_qty || "",
    foil_color: r.foil_color || "",
    foil_code: r.foil_code || "",
    foil_incoming_qty: foilIncoming,
    foil_used_qty: foilUsed,
    foil_remaining_qty: foilSisa,
    foil_size_notes: r.foil_size_notes || "",
    notes: r.notes || "",
  };
}

function normalizeMenuRecord(r) {
  return {
    ...r,
    record_type: r.record_type || "",
    data: r.data && typeof r.data === "object" ? r.data : {},
    operator_name: r.operator_name || "",
  };
}

async function loadData() {
  if (!supabaseClient || profile?.status !== "approved") return;
  if (loadInFlight) return loadInFlight;
  loadInFlight = (async () => {
    const [r, c, p, m] = await Promise.all([
      supabaseClient.from("tj_reports").select("*").order("report_date", { ascending: false }).order("created_at", { ascending: false }).limit(2000),
      supabaseClient.from("tj_reject_causes").select("*").limit(10000),
      supabaseClient.from("tj_report_photos").select("*").order("created_at").limit(5000),
      supabaseClient.from("tj_menu_records").select("*").order("created_at", { ascending: false }).limit(2000),
    ]);
    if (r.error || c.error || p.error) {
      $("listInfo").textContent = "Gagal memuat data terbaru: " + (r.error || c.error || p.error).message;
      return;
    }
    reports = (r.data || []).map(normalizeReport);
    // Bila migration riwayat menu belum dijalankan, riwayat operator
    // lama tetap tampil; simpan menu terpisah akan memberi petunjuk.
    menuRecords = m.error ? [] : (m.data || []).map(normalizeMenuRecord);
    causes = c.data || [];
    photos = p.data || [];
    if (photos.length) {
      const { data: signed } = await supabaseClient.storage
        .from("tj-report-photos")
        .createSignedUrls(photos.map((x) => x.storage_path), 3600);
      const byPath = new Map((signed || []).map((x) => [x.path, x.signedUrl]));
      photos = photos.map((x) => ({ ...x, signedUrl: byPath.get(x.storage_path) || "" }));
    }
    writeCache();
    renderRememberedGoods();
    renderAll();
  })();
  try { await loadInFlight; } finally { loadInFlight = null; }
}

// Refresh latar saat aplikasi kembali terlihat / online.
// Hanya riwayat yang diperbarui; isian form tetap utuh.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && profile?.status === "approved" && !saving) loadData();
});
window.addEventListener("online", () => {
  if (profile?.status === "approved" && !saving) loadData();
});

// Pilihan barang hanya dari riwayat TJ-1060B sendiri.
function rememberedGoods() {
  return [...new Set(reports.map((r) => String(r.product || "").trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "id"));
}
function renderRememberedGoods() {
  const box = $("rememberedGoods");
  if (!box) return;
  const goods = rememberedGoods();
  $("rememberedGoodsWrap").classList.toggle("hidden", !goods.length);
  const current = $("fProduct").value.trim().toLowerCase();
  box.innerHTML = goods.map((name) =>
    `<button type="button" class="goodsChip ${name.toLowerCase() === current ? "on" : ""}" data-good="${escapeHtml(name)}">${escapeHtml(name)}</button>`
  ).join("");
  box.querySelectorAll("[data-good]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const name = btn.dataset.good;
      $("fProduct").value = name;
      $("fProduct").classList.remove("missing");
      const last = reports.find((r) => r.product.trim().toLowerCase() === name.toLowerCase());
      if (last && !$("editingId").value) {
        if (!$("fMaterialName").value.trim()) $("fMaterialName").value = last.material_name || "";
        if (!Number($("fMaterialGsm").value)) $("fMaterialGsm").value = last.material_gsm || "";
        if (!Number($("fHeaterTemp").value)) $("fHeaterTemp").value = last.heater_temperature || "";
        if (!Number($("fSpeedSmooth").value)) $("fSpeedSmooth").value = last.speed_smooth || "";
        if (!$("fMoldName").value.trim()) $("fMoldName").value = last.mold_name || "";
        if (!$("fMoldSize").value.trim()) $("fMoldSize").value = last.mold_size || "";
        if (!$("fFoilSize").value.trim()) $("fFoilSize").value = last.foil_size || "";
        if (!$("fFoilColor").value.trim()) $("fFoilColor").value = last.foil_color || "";
        if (!$("fFoilCode").value.trim()) $("fFoilCode").value = last.foil_code || "";
      }
      renderRememberedGoods();
      updateFormCalc();
    })
  );
  const sug = (values) => [...new Set(values.map((v) => String(v || "").trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "id"))
    .map((v) => `<option value="${escapeHtml(v)}">`).join("");
  const menuData = menuRecords.map((r) => r.data || {});
  $("sugMaterialName").innerHTML = sug([...reports.map((r) => r.material_name), ...menuData.map((d) => d.material_name)]);
  $("sugProduct").innerHTML = sug(reports.map((r) => r.product));
  $("sugMoldName").innerHTML = sug([...reports.map((r) => r.mold_name), ...menuData.map((d) => d.mold_name)]);
  $("sugMoldSize").innerHTML = sug([...reports.map((r) => r.mold_size), ...menuData.map((d) => d.mold_size)]);
  $("sugMoldMaterial").innerHTML = sug([...reports.map((r) => r.mold_material), ...menuData.map((d) => d.mold_material)]);
  $("sugFoilSize").innerHTML = sug([...reports.map((r) => r.foil_size), ...menuData.map((d) => d.foil_size)]);
  $("sugFoilColor").innerHTML = sug([...reports.map((r) => r.foil_color), ...menuData.map((d) => d.foil_color)]);
  $("sugFoilCode").innerHTML = sug([...reports.map((r) => r.foil_code), ...menuData.map((d) => d.foil_code)]);
  const suggestions = [...new Set([...PRESET_CAUSES, ...causes.map((c) => c.cause)])].sort();
  $("causeSuggestions").innerHTML = suggestions
    .map((c) => `<option value="${escapeHtml(c)}">`).join("");
}

function causesFor(reportId) {
  return causes.filter((c) => c.report_id === reportId);
}
function photosFor(reportId) {
  return photos.filter((p) => p.report_id === reportId);
}
function canEdit(report) {
  return profile && (profile.role === "admin" || report.operator_id === currentUser.id);
}
function isAdmin() {
  return profile?.role === "admin" && profile?.status === "approved";
}

// ---------- Notifikasi push langsung ke HP admin ----------
// Tambahan khusus admin: tombolnya hanya ada di Panel admin. Operator
// tidak melihatnya. Setelah laporan tersimpan, aplikasi meminta server
// mengirim notifikasi ke HP admin; kegagalan notifikasi tidak pernah
// menggagalkan penyimpanan laporan.
const PUSH_APP_SOURCE = "tj_1060b";
function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
async function refreshPushButton() {
  const btn = $("enablePushBtn");
  const msg = $("pushMsg");
  if (!btn || !isAdmin()) return;
  if (!pushSupported()) {
    btn.disabled = true;
    btn.textContent = "Notifikasi tidak didukung di browser ini";
    if (msg) msg.textContent = "Buka aplikasi dari Chrome Android, atau instal dulu ke layar utama lalu buka dari ikon aplikasi.";
    return;
  }
  btn.disabled = false;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === "granted") {
      btn.textContent = "Notifikasi aktif di HP ini — kirim tes lagi";
      if (msg && !msg.textContent) msg.textContent = "HP ini sudah terdaftar menerima notifikasi update laporan.";
    } else if (Notification.permission === "denied") {
      btn.textContent = "Notifikasi diblokir browser";
      if (msg) msg.textContent = "Izinkan notifikasi untuk aplikasi ini di pengaturan browser/HP, lalu ketuk tombol ini lagi.";
    } else {
      btn.textContent = "Aktifkan notifikasi di HP ini";
    }
  } catch (_) {}
}
async function invokePushFunction(body) {
  const { data, error } = await supabaseClient.functions.invoke("notify-admin-update", { body });
  if (error) {
    let detail = "";
    try { detail = (await error.context?.clone?.().json())?.error || ""; } catch (_) {}
    throw new Error(detail || error.message || "Server notifikasi menolak permintaan.");
  }
  return data;
}
async function enablePushNotifications() {
  const btn = $("enablePushBtn");
  const msg = $("pushMsg");
  if (!isAdmin() || !pushSupported()) return;
  btn.disabled = true;
  const oldLabel = btn.textContent;
  btn.textContent = "Mengaktifkan…";
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      throw new Error("Izin notifikasi belum diberikan. Izinkan notifikasi untuk aplikasi ini, lalu coba lagi.");
    }
    const data = await invokePushFunction({ action: "public_key" });
    if (!data?.publicKey) throw new Error("Kunci notifikasi belum siap di server.");
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(data.publicKey),
      });
    }
    const json = sub.toJSON();
    const { error: saveError } = await supabaseClient
      .from("admin_push_subscriptions")
      .upsert({
        user_id: currentUser.id,
        endpoint: json.endpoint,
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
        app_source: PUSH_APP_SOURCE,
        user_agent: navigator.userAgent || "",
        updated_at: new Date().toISOString(),
      }, { onConflict: "endpoint" });
    if (saveError) throw saveError;
    const test = await invokePushFunction({ action: "test" });
    if (msg) msg.textContent = test?.sent
      ? "Notifikasi aktif. Tes notifikasi sudah dikirim ke HP ini."
      : "Langganan tersimpan, tetapi tes notifikasi belum terkirim. Coba ketuk tombol ini sekali lagi.";
  } catch (err) {
    if (msg) msg.textContent = "Gagal mengaktifkan notifikasi: " + err.message;
    btn.textContent = oldLabel;
  } finally {
    btn.disabled = false;
    refreshPushButton();
  }
}
async function notifyAdminUpdate(source, recordId, event) {
  if (!recordId || !supabaseClient) return;
  try {
    await Promise.race([
      supabaseClient.functions.invoke("notify-admin-update", {
        body: { action: "notify", source, record_id: recordId, event },
      }),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  } catch (_) {
    // Laporan sudah tersimpan; notifikasi gagal tidak mengubah apa pun.
  }
}
$("enablePushBtn")?.addEventListener("click", enablePushNotifications);


// ---------- Panel admin: persetujuan operator ----------
function fmtDateTime(iso) {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso)).replaceAll(":", ".") + " WIB";
}
function statusBadge(status) {
  if (status === "approved") return '<span class="badge approved">Disetujui</span>';
  if (status === "rejected") return '<span class="badge rejected">Belum aktif</span>';
  return '<span class="badge pending">Menunggu</span>';
}
async function loadProfiles() {
  if (!isAdmin()) return;
  const { data, error } = await supabaseClient
    .from("profiles")
    .select("id,email,nama,role,status,shift_default,created_at")
    .order("created_at", { ascending: true });
  if (error) {
    $("adminMsg").className = "error";
    $("adminMsg").textContent = "Gagal memuat daftar pengguna: " + error.message;
    return;
  }
  allProfiles = data || [];
  renderAdminPanel();
}
function adminUserHtml(p) {
  const isSelf = p.id === currentUser.id;
  const shiftOptions = ["pagi", "malam"]
    .map((sh) => `<option value="${sh}" ${p.shift_default === sh ? "selected" : ""}>Shift ${sh}</option>`)
    .join("");
  const roleOptions = ["operator", "admin"]
    .map((r) => `<option value="${r}" ${p.role === r ? "selected" : ""}>${r === "admin" ? "Admin" : "Operator"}</option>`)
    .join("");
  let buttons = "";
  if (!isSelf && p.status === "pending") {
    buttons = `
      <button type="button" class="btn btn-primary" data-approve="${p.id}">✓ Setujui</button>
      <button type="button" class="btn btn-danger" data-reject="${p.id}">Tolak</button>`;
  } else if (!isSelf && p.status === "approved") {
    buttons = `<button type="button" class="btn btn-danger" data-reject="${p.id}">Nonaktifkan</button>`;
  } else if (!isSelf && p.status === "rejected") {
    buttons = `<button type="button" class="btn btn-primary" data-approve="${p.id}">Aktifkan kembali</button>`;
  }
  return `
  <div class="adminUser">
    <div><strong>${escapeHtml(p.nama)}</strong> ${statusBadge(p.status)}
      <span class="badge">${p.role === "admin" ? "Admin" : "Operator"}</span>
      ${isSelf ? '<span class="badge">Anda</span>' : ""}</div>
    <div class="muted small">${escapeHtml(p.email || "-")} • Shift ${escapeHtml(p.shift_default || "-")} • Daftar ${fmtDateTime(p.created_at)}</div>
    ${isSelf ? '<p class="muted small">Akun admin Anda sendiri tidak bisa diubah dari panel ini.</p>' : `
    <div class="actions">
      <select data-profile-shift="${p.id}" aria-label="Shift ${escapeHtml(p.nama)}">${shiftOptions}</select>
      <select data-profile-role="${p.id}" aria-label="Peran ${escapeHtml(p.nama)}">${roleOptions}</select>
    </div>
    <div class="actions">${buttons}</div>`}
  </div>`;
}
function renderAdminPanel() {
  const pending = allProfiles.filter((p) => p.status === "pending");
  const others = allProfiles.filter((p) => p.status !== "pending");
  $("pendingList").innerHTML = pending.length
    ? pending.map(adminUserHtml).join("")
    : '<p class="muted">Tidak ada operator yang menunggu persetujuan.</p>';
  $("approvedList").innerHTML = others.length
    ? others.map(adminUserHtml).join("")
    : '<p class="muted">Belum ada pengguna lain.</p>';
  document.querySelectorAll("[data-approve]").forEach((btn) =>
    btn.addEventListener("click", () => approveProfileAccount(btn.dataset.approve))
  );
  document.querySelectorAll("[data-reject]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const p = allProfiles.find((x) => x.id === btn.dataset.reject);
      const label = p?.status === "pending" ? "Menolak" : "Menonaktifkan";
      if (!confirm(`${label} akun ${p?.nama || ""} (${p?.email || ""})? Akun itu tidak akan bisa mengakses data.`)) return;
      updateProfile(btn.dataset.reject, { status: "rejected" });
    })
  );
  document.querySelectorAll("[data-profile-shift]").forEach((select) =>
    select.addEventListener("change", () =>
      updateProfile(select.dataset.profileShift, { shift_default: select.value }))
  );
  document.querySelectorAll("[data-profile-role]").forEach((select) =>
    select.addEventListener("change", () => {
      const p = allProfiles.find((x) => x.id === select.dataset.profileRole);
      const label = select.value === "admin"
        ? `Menjadikan ${p?.nama || ""} sebagai ADMIN? Admin bisa menghapus laporan dan foto.`
        : `Mengubah ${p?.nama || ""} menjadi operator biasa?`;
      if (!confirm(label)) {
        renderAdminPanel();
        return;
      }
      updateProfile(select.dataset.profileRole, { role: select.value });
    })
  );
}
function approveProfileAccount(id) {
  const p = allProfiles.find((x) => x.id === id);
  const nama = String(p?.nama || "").trim();
  const duplicate = allProfiles.some((x) =>
    x.id !== id && x.status === "approved" &&
    String(x.nama || "").trim().toLowerCase() === nama.toLowerCase());
  if (duplicate) {
    const msg = $("adminMsg");
    msg.className = "error";
    msg.textContent = `Nama panggilan "${nama}" sudah dipakai akun lain yang disetujui, jadi akun ini tidak bisa disetujui dengan nama panggilan yang sama.`;
    return;
  }
  updateProfile(id, { status: "approved" });
}
async function updateProfile(id, patch) {
  if (!isAdmin() || id === currentUser.id) return;
  const { error } = await supabaseClient.from("profiles").update(patch).eq("id", id);
  const msg = $("adminMsg");
  if (error) {
    msg.className = "error";
    msg.textContent = "Gagal mengubah pengguna: " + error.message;
    await loadProfiles();
    return;
  }
  msg.className = "ok";
  msg.textContent = "Pengguna berhasil diperbarui.";
  await loadProfiles();
}

// ---------- Riwayat gabungan + filter per menu ----------
const HISTORY_LABELS = {
  settingan: "Settingan",
  operator: "Operator",
  cetakan: "Cetakan",
  foil: "Foil",
};
document.querySelectorAll("[data-history-filter]").forEach((btn) =>
  btn.addEventListener("click", () => {
    historyFilter = btn.dataset.historyFilter;
    renderAll();
  })
);
$("searchText").addEventListener("input", renderAll);

function historyItems() {
  const operatorItems = reports.map((r) => ({
    kind: "operator",
    id: r.id,
    created_at: r.created_at || `${r.report_date}T12:00:00+07:00`,
    report: r,
  }));
  const menuItems = menuRecords.map((r) => ({
    kind: r.record_type,
    id: r.id,
    created_at: r.created_at,
    record: r,
  }));
  return [...operatorItems, ...menuItems]
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
}
function historySearchText(item) {
  if (item.kind === "operator") {
    const r = item.report;
    return [HISTORY_LABELS.operator, r.product, r.operator_name, r.shift, r.status, r.notes]
      .join(" ").toLowerCase();
  }
  const r = item.record;
  return [HISTORY_LABELS[item.kind] || item.kind, r.operator_name, JSON.stringify(r.data || {})]
    .join(" ").toLowerCase();
}
function visibleHistoryItems() {
  const q = $("searchText").value.trim().toLowerCase();
  return historyItems().filter((item) =>
    (historyFilter === "all" || item.kind === historyFilter) &&
    (!q || historySearchText(item).includes(q))
  );
}
function renderAll() {
  document.querySelectorAll("[data-history-filter]").forEach((btn) =>
    btn.classList.toggle("active", btn.dataset.historyFilter === historyFilter)
  );
  const subset = visibleHistoryItems();
  const searching = Boolean($("searchText").value.trim());
  const filterLabel = historyFilter === "all" ? "Semua" : HISTORY_LABELS[historyFilter];
  $("listTitle").textContent = searching
    ? `Hasil pencarian — ${filterLabel}`
    : historyFilter === "all"
      ? "Riwayat Laporan TJ-1060B"
      : `Riwayat ${filterLabel} TJ-1060B`;
  $("listInfo").textContent = subset.length
    ? `${subset.length} riwayat ${filterLabel} ditampilkan.`
    : searching
      ? "Tidak ada riwayat yang cocok dengan pencarian."
      : historyFilter === "all"
        ? "Belum ada riwayat. Riwayat mulai kosong, silakan simpan menu pertama."
        : `Belum ada riwayat ${filterLabel}.`;
  $("reportList").innerHTML = subset.map((item) =>
    item.kind === "operator" ? reportCardHtml(item.report) : menuRecordCardHtml(item.record)
  ).join("");
  bindReportCards();
}

function reportCardHtml(r) {
  const rc = causesFor(r.id);
  const detailed = rc.reduce((sum, c) => sum + c.qty, 0);
  const rp = photosFor(r.id);
  const done = r.status === "selesai";
  const causeTags = rc.length
    ? rc.map((c) => `<span>${escapeHtml(c.cause)}: ${fmtNum(c.qty)}</span>`).join("")
    : `<span>Keterangan reject belum dirinci</span>`;
  const photoHtml = rp.map((photo, i) => `
    <div class="photoThumb">
      <img src="${escapeHtml(photo.signedUrl || "")}" alt="Foto reject ${escapeHtml(r.product)}" data-photo-report="${r.id}" data-photo-index="${i}" loading="lazy">
      <span class="tag">Tersimpan</span>
    </div>`).join("");
  return `
  <article class="reportCard history-operator" data-report-card="${r.id}">
    <div class="reportHead">
      <strong>${escapeHtml(r.product)}</strong>
      <span class="headBadges">
        <span class="historyBadge historyBadge-operator">OPERATOR</span>
        <span class="orderBadge ${done ? "selesai" : ""}">${done ? "SELESAI" : "BERJALAN"}</span>
        <span class="shiftBadge ${r.shift === "malam" ? "malam" : ""}">${r.shift === "pagi" ? "SHIFT PAGI" : "SHIFT MALAM"}</span>
      </span>
    </div>
    <div class="muted">${fmtDate(r.report_date)} • Operator: ${escapeHtml(r.operator_name)}</div>
    <div class="kv">
      <div class="kvCat kvIncoming">Bahan datang<b>${fmtNum(r.incoming_qty)}</b></div>
      <div class="kvCat kvAdditional">Tambahan bahan datang<b>${fmtNum(r.additional_qty)}</b></div>
      <div class="kvCat kvGood">Hasil produksi<b>${fmtNum(r.good_qty)}</b></div>
      ${r.hasil_per_jam ? `<div class="kvCat kvGood">Hasil per jam<b>${fmtNum(r.hasil_per_jam)} / jam</b></div>` : ""}
      <div class="kvCat kvReject">Reject / waste<b>${fmtNum(r.reject_qty)}</b></div>
      <div class="kvCat kvReject">% Reject<b>${fmtPct(r.good_qty, r.reject_qty)}</b></div>
      <div class="kvCat kvRemaining">Bahan sisa<b>${fmtNum(r.remaining_qty)}</b></div>
      <div>Tambahan berikutnya<b>${r.has_next_additional ? "Ada" : "Tidak ada"}</b></div>
      <div>Status<b>${done ? "Selesai" : "Berjalan"}</b></div>
    </div>
    <div class="rejectCaption"><strong>Keterangan reject</strong> <span class="muted">(dirinci ${fmtNum(detailed)} dari ${fmtNum(r.reject_qty)}${r.reject_qty > detailed ? `, belum dirinci ${fmtNum(r.reject_qty - detailed)}` : ""})</span></div>
    <div class="causeTags">${causeTags}</div>
    ${r.notes ? `<p>Catatan: ${escapeHtml(r.notes)}</p>` : ""}
    ${photoHtml ? `<div class="photoGrid">${photoHtml}</div>` : ""}
    <div class="actions">
      ${canEdit(r) ? `<button type="button" class="btn" data-edit="${r.id}">Edit</button>` : ""}
      ${canEdit(r) && rp.length < MAX_PHOTOS ? `<label class="btn photoLabel">＋ Tambah foto<input type="file" accept="image/*" multiple hidden data-add-photo="${r.id}"></label>` : ""}
      ${isAdmin() ? `<button type="button" class="btn btn-danger" data-delete="${r.id}">Hapus</button>` : ""}
    </div>
  </article>`;
}

function menuRecordTitle(r) {
  const d = r.data || {};
  if (r.record_type === "settingan") return d.material_name || "Settingan";
  if (r.record_type === "cetakan") return d.mold_name || "Cetakan";
  if (r.record_type === "foil") return d.foil_code || d.foil_size || "Foil";
  return HISTORY_LABELS[r.record_type] || "Riwayat";
}
function menuRecordCardHtml(r) {
  const d = r.data || {};
  const label = HISTORY_LABELS[r.record_type] || r.record_type;
  let body = "";
  if (r.record_type === "settingan") {
    body = `<div class="kv">
      <div>Nama bahan<b>${escapeHtml(d.material_name || "-")}</b></div>
      <div>Tebal bahan<b>${fmtNum(d.material_gsm)} gsm</b></div>
      <div>Suhu heater<b>${fmtNum(d.heater_temperature)} °C</b></div>
      ${d.speed_smooth ? `<div>SPD lancar<b>${fmtNum(d.speed_smooth)}</b></div>` : ""}
    </div>`;
  } else if (r.record_type === "cetakan") {
    body = `<div class="kv">
      <div>Cetakan<b>${escapeHtml(d.mold_name || "-")}</b></div>
      <div>Ukuran cetakan<b>${escapeHtml(d.mold_size || "-")}</b></div>
      <div>Jumlah cetakan<b>${fmtNum(d.mold_qty)}</b></div>
      <div>Bahan cetakan<b>${escapeHtml(d.mold_material || "-")}</b></div>
      <div>Kondisi cetakan<b>${escapeHtml(d.mold_condition || "-")}</b></div>
    </div>
    ${d.mold_condition_notes ? `<p>Keterangan kondisi cetakan: ${escapeHtml(d.mold_condition_notes)}</p>` : ""}`;
  } else if (r.record_type === "foil") {
    body = `<div class="kv">
      <div>Ukuran foil<b>${escapeHtml(d.foil_size || "-")}</b></div>
      <div>Jumlah foil<b>${escapeHtml(d.foil_qty || "-")}</b></div>
      <div>Warna foil<b>${escapeHtml(d.foil_color || "-")}</b></div>
      <div>Kode foil<b>${escapeHtml(d.foil_code || "-")}</b></div>
      <div class="kvCat kvIncoming">Foil datang<b>${fmtNum(d.foil_incoming_qty)}</b></div>
      <div class="kvCat kvReject">Foil terpakai<b>${fmtNum(d.foil_used_qty)}</b></div>
      <div class="kvCat kvFoil">Sisa foil<b>${fmtNum(d.foil_remaining_qty)}</b></div>
      <div>Keterangan ukuran<b>${escapeHtml(d.foil_size_notes || "-")}</b></div>
    </div>`;
  }
  return `
  <article class="reportCard history-${escapeHtml(r.record_type)}" data-menu-card="${r.id}">
    <div class="reportHead">
      <strong>${escapeHtml(menuRecordTitle(r))}</strong>
      <span class="headBadges">
        <span class="historyBadge historyBadge-${escapeHtml(r.record_type)}">${escapeHtml(label.toUpperCase())}</span>
      </span>
    </div>
    <div class="muted">${fmtDateTime(r.created_at)} • Disimpan oleh: ${escapeHtml(r.operator_name || "-")}</div>
    ${body}
    <div class="actions">
      ${canEditMenuRecord(r) ? `<button type="button" class="btn" data-edit-menu="${r.id}">Edit</button>` : ""}
      ${isAdmin() ? `<button type="button" class="btn btn-danger" data-delete-menu="${r.id}">Hapus</button>` : ""}
    </div>
  </article>`;
}
function canEditMenuRecord(r) {
  return profile && (profile.role === "admin" || r.operator_id === currentUser.id);
}

function bindReportCards() {
  document.querySelectorAll("[data-edit]").forEach((btn) =>
    btn.addEventListener("click", () => startEdit(btn.dataset.edit))
  );
  document.querySelectorAll("[data-delete]").forEach((btn) =>
    btn.addEventListener("click", () => deleteReport(btn.dataset.delete))
  );
  document.querySelectorAll("[data-edit-menu]").forEach((btn) =>
    btn.addEventListener("click", () => startEditMenuRecord(btn.dataset.editMenu))
  );
  document.querySelectorAll("[data-delete-menu]").forEach((btn) =>
    btn.addEventListener("click", () => deleteMenuRecord(btn.dataset.deleteMenu))
  );
  document.querySelectorAll("[data-add-photo]").forEach((input) =>
    input.addEventListener("change", async () => {
      const report = reports.find((r) => r.id === input.dataset.addPhoto);
      if (report) await addPhotosToExistingReport(report, [...input.files]);
      input.value = "";
    })
  );
  document.querySelectorAll("[data-photo-report]").forEach((img) =>
    img.addEventListener("click", () =>
      openPhotoModal(photosFor(img.dataset.photoReport), Number(img.dataset.photoIndex)))
  );
}

async function deleteReport(id) {
  const report = reports.find((r) => r.id === id);
  if (!report || !isAdmin()) return;
  if (!confirm(`Hapus laporan "${report.product}" tanggal ${fmtDate(report.report_date)}? Foto di laporan ini juga ikut terhapus.`)) return;
  const paths = photosFor(id).map((p) => p.storage_path);
  if (paths.length) {
    const { error } = await supabaseClient.storage.from("tj-report-photos").remove(paths);
    if (error) { alert("Gagal menghapus foto: " + error.message); return; }
  }
  const { error } = await supabaseClient.from("tj_reports").delete().eq("id", id);
  if (error) { alert("Gagal menghapus laporan: " + error.message); return; }
  if ($("editingId").value === id) resetForm();
  await loadData();
}

// ---------- Formulir ----------
function setShift(shift) {
  selectedShift = shift;
  $("shiftPagi").classList.toggle("active", shift === "pagi");
  $("shiftMalam").classList.toggle("active", shift === "malam");
  updateFormCalc();
}
$("shiftPagi").addEventListener("click", () => setShift("pagi"));
$("shiftMalam").addEventListener("click", () => setShift("malam"));

function setNextAdditional(value) {
  hasNextAdditional = Boolean(value);
  $("nextAddNo").classList.toggle("active", !hasNextAdditional);
  $("nextAddYes").classList.toggle("active", hasNextAdditional);
  updateFormCalc();
}
$("nextAddNo").addEventListener("click", () => setNextAdditional(false));
$("nextAddYes").addEventListener("click", () => setNextAdditional(true));

function formNumbers() {
  return {
    incoming: parseNum($("fIncoming").value),
    additional: parseNum($("fAdditional").value),
    good: parseNum($("fGood").value),
    reject: parseNum($("fReject").value),
    foilIncoming: parseNum($("fFoilIncoming").value),
    foilUsed: parseNum($("fFoilUsed").value),
  };
}
function cleanRejectDetails() {
  return rejectDetails
    .map((d) => ({ name: String(d.name || "").trim(), qty: Number(d.qty) || 0 }))
    .filter((d) => d.name || d.qty > 0);
}
function rejectDetailTotal() {
  return cleanRejectDetails().reduce((sum, d) => sum + d.qty, 0);
}
function hasilPerJamCalc(good) {
  const a = $("fWorkStart")?.value, b = $("fWorkEnd")?.value;
  if (!a || !b || !good) return 0;
  const [ah, am] = a.split(":").map(Number), [bh, bm] = b.split(":").map(Number);
  let mins = (bh * 60 + bm) - (ah * 60 + am);
  if (mins <= 0) mins += 24 * 60;
  return Math.round((good / (mins / 60)) * 100) / 100;
}
function updateFormCalc() {
  const n = formNumbers();
  const sisa = calcSisa(n.incoming, n.additional, n.good, n.reject);
  const foilSisa = calcFoilSisa(n.foilIncoming, n.foilUsed);
  const detail = rejectDetailTotal();
  const belum = n.reject - detail;
  $("fRemaining").textContent = fmtNum(sisa);
  $("sisaFormula").textContent =
    `Otomatis terisi: ${fmtNum(n.incoming)} + ${fmtNum(n.additional)} − ${fmtNum(n.good)} − ${fmtNum(n.reject)} = ${fmtNum(sisa)}`;
  $("sisaBox").classList.toggle("negative", sisa < 0);
  const hpj = hasilPerJamCalc(n.good);
  if ($("fHasilPerJam")) $("fHasilPerJam").value = hpj ? fmtNum(hpj) + " / jam" : "";
  $("fFoilRemaining").textContent = fmtNum(foilSisa);
  $("foilSisaFormula").textContent =
    `Otomatis terisi: ${fmtNum(n.foilIncoming)} − ${fmtNum(n.foilUsed)} = ${fmtNum(foilSisa)}`;
  $("foilSisaBox").classList.toggle("negative", foilSisa < 0);
  const totalBox = $("rejectTotal");
  totalBox.classList.toggle("bad", belum < 0);
  totalBox.innerHTML =
    `Reject / waste: <b>${fmtNum(n.reject)}</b><br>` +
    `Jumlah keterangan reject: <b>${fmtNum(detail)}</b><br>` +
    (belum > 0
      ? `Belum dirinci: <b>${fmtNum(belum)}</b>`
      : belum === 0
        ? "Keterangan reject sudah pas."
        : `Keterangan reject kelebihan <b>${fmtNum(Math.abs(belum))}</b>. Periksa lagi.`);
  const menuNol = n.incoming === 0 && n.additional === 0 && n.good === 0 && n.reject === 0;
  const statusBox = $("statusBox");
  if (menuNol && !$("editingId").value) {
    statusBox.className = "statusBox zero";
    statusBox.innerHTML = "MENU 0<small>Menu 0, tetapi barang tercatat dan riwayat tetap ada.</small>";
  } else if (reportStatus(sisa, hasNextAdditional) === "selesai") {
    statusBox.className = "statusBox done";
    statusBox.innerHTML = "BAHAN HABIS — SELESAI<small>Tekan Simpan Operator satu kali di menu Operator. Setelah laporan tersimpan, menu langsung mulai dari 0.</small>";
  } else {
    statusBox.className = "statusBox run";
    statusBox.innerHTML = "BERJALAN<small>" +
      (sisa > 0
        ? `Bahan masih sisa ${fmtNum(sisa)}, lanjut shift berikutnya.`
        : sisa === 0
          ? "Bahan habis, tetapi masih ada tambahan bahan berikutnya."
          : "Bahan sisa tidak boleh minus. Periksa angkanya.") +
      "</small>";
  }
  return { ...n, sisa, foilSisa, detail };
}

document.querySelectorAll(".angka").forEach((el) =>
  el.addEventListener("input", () => { formatNumberInput(el); updateFormCalc(); })
);
$("fProduct").addEventListener("input", () => {
  $("fProduct").classList.remove("missing");
  renderRememberedGoods();
});
$("fOperator").addEventListener("input", () => $("fOperator").classList.remove("missing"));

function renderRejectRows() {
  $("rejectRows").innerHTML = rejectDetails.map((d, i) => `
    <div class="rejectRow">
      <input data-reject-name="${i}" list="causeSuggestions" placeholder="Keterangan reject" value="${escapeHtml(d.name)}" autocomplete="off">
      <input data-reject-qty="${i}" class="angkaReject" type="text" inputmode="numeric" pattern="[0-9.]*" autocomplete="off" placeholder="Jumlah" value="${fmtNum(d.qty)}" aria-label="Jumlah keterangan reject">
      <button type="button" data-remove-reject="${i}" title="Hapus baris ini">×</button>
    </div>`).join("");
  document.querySelectorAll("[data-reject-name]").forEach((input) =>
    input.addEventListener("input", () => {
      rejectDetails[Number(input.dataset.rejectName)].name = input.value;
      updateFormCalc();
    })
  );
  document.querySelectorAll("[data-reject-qty]").forEach((input) =>
    input.addEventListener("input", () => {
      formatNumberInput(input);
      rejectDetails[Number(input.dataset.rejectQty)].qty = parseNum(input.value);
      updateFormCalc();
    })
  );
  document.querySelectorAll("[data-remove-reject]").forEach((btn) =>
    btn.addEventListener("click", () => {
      rejectDetails.splice(Number(btn.dataset.removeReject), 1);
      if (!rejectDetails.length) rejectDetails = [{ name: "", qty: 0 }];
      renderRejectRows();
      updateFormCalc();
    })
  );
}
$("addRejectBtn").addEventListener("click", () => {
  rejectDetails.push({ name: "", qty: 0 });
  renderRejectRows();
  updateFormCalc();
  document.querySelector(`[data-reject-name="${rejectDetails.length - 1}"]`)?.focus();
});

// ---------- Foto ----------
async function compressImage(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  let width, height, source;
  if (bitmap) {
    width = bitmap.width; height = bitmap.height; source = bitmap;
  } else {
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve; img.onerror = reject; img.src = url;
    });
    width = img.naturalWidth; height = img.naturalHeight; source = img;
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Foto gagal diproses"))), "image/jpeg", 0.82)
  );
}

function existingFormPhotos() {
  const id = $("editingId").value;
  return id ? photosFor(id) : [];
}
function renderPhotoPreview() {
  const existing = existingFormPhotos();
  const existingHtml = existing.map((p, i) => `
    <div class="photoThumb">
      <img src="${escapeHtml(p.signedUrl || "")}" alt="Foto tersimpan" data-form-photo="${i}">
      <span class="tag">Tersimpan</span>
    </div>`).join("");
  const draftHtml = draftPhotos.map((p, i) => `
    <div class="photoThumb">
      <img src="${p.url}" alt="Foto baru">
      <span class="tag draft">Menempel saat disimpan</span>
      <button type="button" class="removeDraft" data-remove-draft="${i}" aria-label="Batalkan foto">✕</button>
    </div>`).join("");
  $("photoPreview").innerHTML = existingHtml + draftHtml;
  document.querySelectorAll("[data-remove-draft]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const [removed] = draftPhotos.splice(Number(btn.dataset.removeDraft), 1);
      if (removed) URL.revokeObjectURL(removed.url);
      renderPhotoPreview();
    })
  );
  document.querySelectorAll("[data-form-photo]").forEach((img) =>
    img.addEventListener("click", () =>
      openPhotoModal(existingFormPhotos(), Number(img.dataset.formPhoto)))
  );
}

async function uploadPhoto(reportId, blob) {
  const path = `${reportId}/${currentUser.id}/${crypto.randomUUID()}.jpg`;
  const { error: upError } = await supabaseClient.storage
    .from("tj-report-photos")
    .upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (upError) throw upError;
  const { error: metaError } = await supabaseClient.from("tj_report_photos").insert({
    report_id: reportId,
    storage_path: path,
    uploaded_by: currentUser.id,
  });
  if (metaError) throw metaError;
}

async function addPhotosToExistingReport(report, files) {
  if (!files.length) return;
  const current = photosFor(report.id).length;
  if (current + files.length > MAX_PHOTOS) {
    alert(`Maksimal ${MAX_PHOTOS} foto per laporan. Laporan ini sudah punya ${current} foto.`);
    return;
  }
  try {
    for (const file of files) {
      const blob = await compressImage(file);
      await uploadPhoto(report.id, blob);
    }
    await loadData();
    if ($("editingId").value === report.id) renderPhotoPreview();
    $("formOk").textContent = "Foto tersimpan otomatis.";
  } catch (err) {
    alert("Gagal menyimpan foto: " + err.message);
  }
}

async function handleFormPhotoFiles(files) {
  if (!files.length) return;
  const editingId = $("editingId").value;
  if (editingId) {
    const report = reports.find((r) => r.id === editingId);
    if (report) await addPhotosToExistingReport(report, files);
    return;
  }
  if (draftPhotos.length + files.length > MAX_PHOTOS) {
    alert(`Maksimal ${MAX_PHOTOS} foto per laporan.`);
    return;
  }
  try {
    for (const file of files) {
      const blob = await compressImage(file);
      draftPhotos.push({ blob, url: URL.createObjectURL(blob) });
    }
    renderPhotoPreview();
  } catch (err) {
    alert("Foto gagal diproses: " + err.message);
  }
}
$("photoCamera").addEventListener("change", async (e) => {
  await handleFormPhotoFiles([...e.target.files]);
  e.target.value = "";
});
$("photoGallery").addEventListener("change", async (e) => {
  await handleFormPhotoFiles([...e.target.files]);
  e.target.value = "";
});

// ---------- Simpan / edit ----------
function clearDraftPhotos() {
  draftPhotos.forEach((photo) => URL.revokeObjectURL(photo.url));
  draftPhotos = [];
}
function setNumberField(id, value) { $(id).value = fmtNum(value); }

function identityFields() {
  return {
    materialName: $("fMaterialName").value,
    materialGsm: $("fMaterialGsm").value,
    heaterTemp: $("fHeaterTemp").value,
    speedSmooth: $("fSpeedSmooth").value,
    workStart: $("fWorkStart").value,
    workEnd: $("fWorkEnd").value,
    product: $("fProduct").value,
    moldName: $("fMoldName").value,
    moldSize: $("fMoldSize").value,
    moldQty: $("fMoldQty").value,
    moldMaterial: $("fMoldMaterial").value,
    moldCondition: $("fMoldCondition").value,
    moldConditionNotes: $("fMoldConditionNotes").value,
    foilSize: $("fFoilSize").value,
    foilQty: $("fFoilQty").value,
    foilColor: $("fFoilColor").value,
    foilCode: $("fFoilCode").value,
    foilSizeNotes: $("fFoilSizeNotes").value,
  };
}
function applyIdentityFields(v) {
  $("fMaterialName").value = v.materialName || "";
  $("fMaterialGsm").value = v.materialGsm || "";
  $("fHeaterTemp").value = v.heaterTemp || "";
  $("fSpeedSmooth").value = v.speedSmooth || "";
  $("fWorkStart").value = v.workStart || "";
  $("fWorkEnd").value = v.workEnd || "";
  $("fProduct").value = v.product || "";
  $("fMoldName").value = v.moldName || "";
  $("fMoldSize").value = v.moldSize || "";
  $("fMoldQty").value = v.moldQty || "0";
  $("fMoldMaterial").value = v.moldMaterial || "";
  $("fMoldCondition").value = v.moldCondition || "";
  $("fMoldConditionNotes").value = v.moldConditionNotes || "";
  $("fFoilSize").value = v.foilSize || "";
  $("fFoilQty").value = v.foilQty || "";
  $("fFoilColor").value = v.foilColor || "";
  $("fFoilCode").value = v.foilCode || "";
  $("fFoilSizeNotes").value = v.foilSizeNotes || "";
}


function setSavedLock(lock) {
  savedLock = lock;
  const btn = $("saveOperatorBtn");
  if (!btn) return;
  btn.disabled = lock;
  btn.textContent = lock ? "Sudah tersimpan" : "Simpan Operator";
}
$("reportForm").addEventListener("input", () => {
  if (savedLock) setSavedLock(false);
});
$("reportForm").addEventListener("change", () => {
  if (savedLock) setSavedLock(false);
});

function resetForm() {
  savedLock = false;
  $("reportForm").reset();
  $("editingId").value = "";
  $("formTitle").textContent = "Settingan Mesin";
  $("saveBtn").textContent = "Simpan Foil";
  $("saveOperatorBtn").textContent = "Simpan Operator";
  $("cancelOperatorEditBtn").classList.add("hidden");
  $("cancelEditBtn").classList.add("hidden");
  $("fDate").value = jakartaToday();
  applyIdentityFields({});
  $("fOperator").value = "";
  setNumberField("fIncoming", 0);
  setNumberField("fAdditional", 0);
  setNumberField("fGood", 0);
  setNumberField("fReject", 0);
  setNumberField("fFoilIncoming", 0);
  setNumberField("fFoilUsed", 0);
  $("fNotes").value = "";
  rejectDetails = [{ name: "", qty: 0 }];
  clearDraftPhotos();
  clientRequestId = newClientRequestId();
  setShift(profile?.shift_default || "pagi");
  setNextAdditional(false);
  renderRejectRows();
  renderPhotoPreview();
  renderRememberedGoods();
  $("formError").textContent = "";
  $("causeError").textContent = "";
  showTab("settingan");
  updateFormCalc();
}
function cancelOperatorEdit() {
  resetForm();
  $("operatorOk").textContent = "Edit dibatalkan. Riwayat tidak berubah dan menu kembali 0.";
}
$("cancelEditBtn").addEventListener("click", cancelOperatorEdit);
$("cancelOperatorEditBtn").addEventListener("click", cancelOperatorEdit);

// Setelah simpan berhasil: atur menu untuk shift berikutnya sesuai
// sisa/status, tanpa menyentuh riwayat dan pilihan barang tercatat.
function resetAfterSave(saved, identity) {
  const nextShift = saved.shift === "pagi" ? "malam" : "pagi";
  $("editingId").value = "";
  $("formTitle").textContent = "Settingan Mesin";
  $("saveBtn").textContent = "Simpan Foil";
  $("saveOperatorBtn").textContent = "Simpan Operator";
  $("cancelOperatorEditBtn").classList.add("hidden");
  $("cancelEditBtn").classList.add("hidden");
  $("fDate").value = jakartaToday();
  $("fOperator").value = profile?.nama || ""; // nama terkunci sesuai akun
  $("fNotes").value = "";
  rejectDetails = [{ name: "", qty: 0 }];
  clearDraftPhotos();
  clientRequestId = newClientRequestId();
  setNextAdditional(false);
  // Setelah simpan semua angka kembali 0, kecuali bahan sisa yang
  // menjadi bahan datang berikutnya; riwayat tetap menyimpan angka asli.
  if (saved.status === "selesai") {
    applyIdentityFields({});
  } else {
    applyIdentityFields({ ...identity, materialGsm: "", heaterTemp: "", speedSmooth: "", moldQty: "0", foilQty: "" });
  }
  setNumberField("fIncoming", saved.status === "selesai" ? 0 : (saved.remaining_qty || 0));
  setNumberField("fFoilIncoming", 0);
  setNumberField("fAdditional", 0);
  setNumberField("fGood", 0);
  setNumberField("fReject", 0);
  setNumberField("fFoilUsed", 0);
  setShift(nextShift);
  renderRejectRows();
  renderPhotoPreview();
  renderRememberedGoods();
  $("formError").textContent = "";
  $("causeError").textContent = "";
  showTab(saved.status === "selesai" ? "settingan" : "operator");
  updateFormCalc();
  setSavedLock(true);
}

function startEdit(id) {
  savedLock = false;
  const r = reports.find((x) => x.id === id);
  if (!r || !canEdit(r)) return;
  $("editingId").value = r.id;
  $("formTitle").textContent = "Edit Laporan — Settingan Mesin";
  $("saveOperatorBtn").textContent = "Simpan Perubahan Operator";
  $("cancelEditBtn").classList.remove("hidden");
  $("cancelOperatorEditBtn").classList.remove("hidden");
  $("fDate").value = r.report_date;
  setShift(r.shift);
  $("fOperator").value = r.operator_name || "";
  applyIdentityFields({
    materialName: r.material_name,
    materialGsm: r.material_gsm || "",
    heaterTemp: r.heater_temperature || "",
    speedSmooth: r.speed_smooth || "",
    workStart: (r.work_start || "").slice(0,5),
    workEnd: (r.work_end || "").slice(0,5),
    product: r.product,
    moldName: r.mold_name,
    moldSize: r.mold_size,
    moldQty: fmtNum(r.mold_qty),
    moldMaterial: r.mold_material,
    moldCondition: r.mold_condition,
    moldConditionNotes: r.mold_condition_notes,
    foilSize: r.foil_size,
    foilQty: r.foil_qty,
    foilColor: r.foil_color,
    foilCode: r.foil_code,
    foilSizeNotes: r.foil_size_notes,
  });
  setNumberField("fIncoming", r.incoming_qty);
  setNumberField("fAdditional", r.additional_qty);
  setNumberField("fGood", r.good_qty);
  setNumberField("fReject", r.reject_qty);
  setNumberField("fFoilIncoming", r.foil_incoming_qty);
  setNumberField("fFoilUsed", r.foil_used_qty);
  $("fNotes").value = r.notes || "";
  rejectDetails = causesFor(r.id).length
    ? causesFor(r.id).map((c) => ({ name: c.cause, qty: c.qty }))
    : [{ name: "", qty: 0 }];
  clearDraftPhotos();
  clientRequestId = r.client_request_id || newClientRequestId();
  setNextAdditional(Boolean(r.has_next_additional));
  renderRejectRows();
  renderPhotoPreview();
  renderRememberedGoods();
  $("formError").textContent = "";
  $("causeError").textContent = "";
  $("formOk").textContent = "";
  showTab("operator");
  updateFormCalc();
  $("panel-operator").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function saveOperatorReport() {
  if (saving || savedLock) return; // anti-spam
  if (saving) return; // simpan cukup sekali
  $("operatorError").textContent = "";
  $("causeError").textContent = "";
  $("operatorOk").textContent = "";

  const operatorName = $("fOperator").value.trim();
  const productValue = $("fProduct").value.trim();
  const missing = [];
  if (!operatorName) missing.push($("fOperator"));
  if (!productValue) missing.push($("fProduct"));
  if (missing.length) {
    missing.forEach((el) => el.classList.add("missing"));
    $("operatorError").textContent =
      "Isi dulu yang merah di menu Operator: " +
      (missing.length === 2 ? "nama operator dan nama barang / order" :
        missing[0].id === "fOperator" ? "nama operator" : "nama barang / order") + ".";
    showTab("operator");
    missing[0].scrollIntoView({ behavior: "smooth", block: "center" });
    missing[0].focus();
    return;
  }

  const n = updateFormCalc();
  if (n.sisa < 0) {
    $("operatorError").textContent =
      "Bahan sisa tidak boleh minus. Periksa bahan datang, tambahan bahan datang, hasil produksi, dan reject / waste.";
    showTab("operator");
    return;
  }
  if (n.foilSisa < 0) {
    $("operatorError").textContent =
      "Sisa foil tidak boleh minus. Foil terpakai tidak boleh melebihi foil datang.";
    showTab("foil");
    return;
  }
  const details = cleanRejectDetails();
  const incomplete = details.find((d) => (d.name && d.qty <= 0) || (!d.name && d.qty > 0));
  if (incomplete) {
    $("causeError").textContent = "Keterangan reject harus lengkap: tulis keterangannya dan isi jumlahnya.";
    showTab("operator");
    return;
  }
  const seenCauses = new Set();
  for (const d of details) {
    const key = d.name.toLowerCase();
    if (seenCauses.has(key)) {
      $("causeError").textContent = `Keterangan reject "${d.name}" dobel. Gabungkan jumlahnya dalam satu baris.`;
      showTab("operator");
      return;
    }
    seenCauses.add(key);
  }
  if (n.detail > n.reject) {
    $("causeError").textContent =
      `Jumlah keterangan reject (${fmtNum(n.detail)}) tidak boleh lebih besar dari reject / waste (${fmtNum(n.reject)}).`;
    showTab("operator");
    return;
  }
  const materialGsm = Number($("fMaterialGsm").value || 0);
  const heaterTemp = Number($("fHeaterTemp").value || 0);
  if (!Number.isFinite(materialGsm) || materialGsm < 0) {
    $("operatorError").textContent = "Tebal bahan harus angka 0 atau lebih.";
    showTab("settingan");
    return;
  }
  if (!Number.isFinite(heaterTemp) || heaterTemp < 0) {
    $("operatorError").textContent = "Suhu heater harus angka 0 atau lebih.";
    showTab("settingan");
    return;
  }

  const editingId = $("editingId").value;
  const existing = editingId ? reports.find((r) => r.id === editingId) : null;
  const status = reportStatus(n.sisa, hasNextAdditional);
  const identity = identityFields();
  const payload = {
    report_date: $("fDate").value || jakartaToday(),
    shift: selectedShift,
    operator_id: existing ? existing.operator_id : currentUser.id,
    operator_name: operatorName,
    product: productValue,
    material_name: $("fMaterialName").value.trim(),
    material_gsm: materialGsm,
    heater_temperature: heaterTemp,
    speed_smooth: Number($("fSpeedSmooth").value || 0),
    incoming_qty: n.incoming,
    additional_qty: n.additional,
    good_qty: n.good,
    work_start: $("fWorkStart").value || null,
    work_end: $("fWorkEnd").value || null,
    hasil_per_jam: hasilPerJamCalc(n.good),
    reject_qty: n.reject,
    remaining_qty: n.sisa,
    has_next_additional: hasNextAdditional,
    status,
    mold_name: $("fMoldName").value.trim(),
    mold_size: $("fMoldSize").value.trim(),
    mold_qty: parseNum($("fMoldQty").value),
    mold_material: $("fMoldMaterial").value.trim(),
    mold_condition: $("fMoldCondition").value,
    mold_condition_notes: $("fMoldConditionNotes").value.trim(),
    foil_size: $("fFoilSize").value.trim(),
    foil_qty: $("fFoilQty").value.trim(),
    foil_color: $("fFoilColor").value.trim(),
    foil_code: $("fFoilCode").value.trim(),
    foil_incoming_qty: n.foilIncoming,
    foil_used_qty: n.foilUsed,
    foil_remaining_qty: n.foilSisa,
    foil_size_notes: $("fFoilSizeNotes").value.trim(),
    client_request_id: clientRequestId,
    notes: $("fNotes").value.trim(),
  };

  saving = true;
  $("saveOperatorBtn").disabled = true;
  const saveLabel = $("saveOperatorBtn").textContent;
  $("saveOperatorBtn").textContent = "Menyimpan…";
  try {
    let reportId = editingId;
    if (editingId) {
      const oldCauses = causesFor(editingId).map((c) => ({
        report_id: editingId, cause: c.cause, qty: c.qty,
      }));
      const { error: delError } = await supabaseClient
        .from("tj_reject_causes").delete().eq("report_id", editingId);
      if (delError) throw delError;
      const { error } = await supabaseClient.from("tj_reports").update(payload).eq("id", editingId);
      if (error) {
        if (oldCauses.length) await supabaseClient.from("tj_reject_causes").insert(oldCauses);
        throw error;
      }
    } else {
      const { data, error } = await supabaseClient
        .from("tj_reports").insert(payload).select("id").single();
      if (error) {
        // Anti-dobel: client_request_id yang sama sudah tersimpan.
        const duplicate = error.code === "23505" || /duplicate|unique/i.test(error.message || "");
        if (!duplicate) throw error;
        const { data: found, error: findError } = await supabaseClient
          .from("tj_reports").select("id")
          .eq("client_request_id", clientRequestId).single();
        if (findError || !found) throw error;
        reportId = found.id;
      } else {
        reportId = data.id;
      }
      $("editingId").value = reportId;
      const { error: delError } = await supabaseClient
        .from("tj_reject_causes").delete().eq("report_id", reportId);
      if (delError) throw delError;
    }

    if (details.length) {
      const { error } = await supabaseClient.from("tj_reject_causes").insert(
        details.map((d) => ({ report_id: reportId, cause: d.name, qty: d.qty }))
      );
      if (error) throw error;
    }

    for (const draft of draftPhotos) {
      if (draft.uploaded) continue;
      await uploadPhoto(reportId, draft.blob);
      draft.uploaded = true;
    }

    const saved = normalizeReport({ ...payload, id: reportId });
    await notifyAdminUpdate("tj_report", reportId, editingId ? "update" : "insert");
    await loadData();
    resetAfterSave(saved, identity);
    $("operatorOk").textContent = editingId
      ? `Perubahan laporan ${saved.product} shift ${saved.shift} tersimpan satu kali, tidak dobel. Riwayat tetap ada.`
      : saved.status === "selesai"
        ? `Laporan ${saved.product} shift ${saved.shift} tersimpan satu kali. Menu sekarang 0 semua, riwayat tetap ada.`
        : `Laporan ${saved.product} shift ${saved.shift} tersimpan satu kali. Bahan sisa ${fmtNum(saved.remaining_qty)} dan sisa foil ${fmtNum(saved.foil_remaining_qty)} menjadi bahan/foil datang shift berikutnya.`;
  } catch (err) {
    const migrationHint = /tj_reports|tj_reject_causes|tj_report_photos|schema cache|does not exist/i.test(err.message || "")
      ? " Database mungkin belum menjalankan migration-tj-1060b.sql."
      : "";
    $("operatorError").textContent = "Gagal menyimpan: " + err.message + migrationHint;
    showTab("operator");
    $("saveOperatorBtn").textContent = saveLabel;
  } finally {
    saving = false;
    $("saveOperatorBtn").disabled = false;
    if ($("saveOperatorBtn").textContent === "Menyimpan…") $("saveOperatorBtn").textContent = saveLabel;
    updateFormCalc();
  }
}



// ---------- Simpan tiap menu: Settingan / Cetakan / Foil ----------
function menuButton(type) {
  return { settingan: $("saveSettinganBtn"), cetakan: $("saveCetakanBtn"), foil: $("saveBtn") }[type];
}
function setMenuSavedLock(type, lock) {
  if (lock) menuSavedLocks.add(type); else menuSavedLocks.delete(type);
  const btn = menuButton(type);
  if (!btn) return;
  btn.disabled = lock;
  btn.textContent = lock ? "Sudah tersimpan" : `Simpan ${HISTORY_LABELS[type]}`;
}
function menuCancelButton(type) {
  return {
    settingan: $("cancelSettinganEditBtn"),
    cetakan: $("cancelCetakanEditBtn"),
    foil: $("cancelFoilEditBtn"),
  }[type];
}
function setMenuMessage(type, errorText, okText) {
  const prefix = type === "foil" ? "form" : type;
  $(prefix + "Error").textContent = errorText || "";
  $(prefix + "Ok").textContent = okText || "";
}
function clearMenuEdit(type) {
  if (editingMenuRecord?.record_type === type) editingMenuRecord = null;
  const label = HISTORY_LABELS[type];
  menuButton(type).textContent = `Simpan ${label}`;
  menuCancelButton(type).classList.add("hidden");
}
function collectMenuData(type) {
  if (type === "settingan") {
    const materialGsm = Number($("fMaterialGsm").value || 0);
    const heaterTemp = Number($("fHeaterTemp").value || 0);
    if (!$("fMaterialName").value.trim()) return { error: "Isi nama bahan dulu." };
    if (!Number.isFinite(materialGsm) || materialGsm < 0) return { error: "Tebal bahan harus angka 0 atau lebih." };
    if (!Number.isFinite(heaterTemp) || heaterTemp < 0) return { error: "Suhu heater harus angka 0 atau lebih." };
    return { data: {
      material_name: $("fMaterialName").value.trim(),
      material_gsm: materialGsm,
      heater_temperature: heaterTemp,
      speed_smooth: Number($("fSpeedSmooth").value || 0),
    } };
  }
  if (type === "cetakan") {
    if (!$("fMoldName").value.trim()) return { error: "Isi nama cetakan dulu." };
    if (!$("fMoldSize").value.trim()) return { error: "Isi ukuran cetakan dulu." };
    return { data: {
      mold_name: $("fMoldName").value.trim(),
      mold_size: $("fMoldSize").value.trim(),
      mold_qty: parseNum($("fMoldQty").value),
      mold_material: $("fMoldMaterial").value.trim(),
      mold_condition: $("fMoldCondition").value,
      mold_condition_notes: $("fMoldConditionNotes").value.trim(),
    } };
  }
  const n = updateFormCalc();
  if (!$("fFoilSize").value.trim() && !$("fFoilCode").value.trim()) {
    return { error: "Isi ukuran foil atau kode foil dulu." };
  }
  if (n.foilSisa < 0) return { error: "Sisa foil tidak boleh minus. Foil terpakai tidak boleh melebihi foil datang." };
  return { data: {
    foil_size: $("fFoilSize").value.trim(),
    foil_qty: $("fFoilQty").value.trim(),
    foil_color: $("fFoilColor").value.trim(),
    foil_code: $("fFoilCode").value.trim(),
    foil_incoming_qty: n.foilIncoming,
    foil_used_qty: n.foilUsed,
    foil_remaining_qty: n.foilSisa,
    foil_size_notes: $("fFoilSizeNotes").value.trim(),
  } };
}

async function saveMenuRecord(type) {
  if (menuSaving || saving || menuSavedLocks.has(type)) return; // anti-spam
  setMenuMessage(type, "", "");
  const collected = collectMenuData(type);
  if (collected.error) {
    setMenuMessage(type, collected.error, "");
    showTab(type);
    return;
  }
  const editing = editingMenuRecord?.record_type === type ? editingMenuRecord : null;
  const existing = editing ? menuRecords.find((r) => r.id === editing.id) : null;
  const payload = {
    record_type: type,
    data: collected.data,
    operator_id: existing ? existing.operator_id : currentUser.id,
    operator_name: existing?.operator_name || profile.nama,
    client_request_id: editing?.client_request_id || newClientRequestId(),
  };
  const btn = menuButton(type);
  const label = btn.textContent;
  menuSaving = true;
  btn.disabled = true;
  btn.textContent = "Menyimpan…";
  try {
    let menuRecordId = editing ? editing.id : null;
    if (editing) {
      const { error } = await supabaseClient
        .from("tj_menu_records").update(payload).eq("id", editing.id);
      if (error) throw error;
    } else {
      const { data, error } = await supabaseClient
        .from("tj_menu_records").insert(payload).select("id").single();
      if (error) {
        const duplicate = error.code === "23505" || /duplicate|unique/i.test(error.message || "");
        if (!duplicate) throw error;
        const { data: found } = await supabaseClient
          .from("tj_menu_records").select("id")
          .eq("client_request_id", payload.client_request_id).single();
        menuRecordId = found?.id || null;
      } else {
        menuRecordId = data.id;
      }
    }
    await notifyAdminUpdate("tj_menu", menuRecordId, editing ? "update" : "insert");
    // Isian semua menu tetap utuh; hanya mode edit menu ini yang selesai.
    clearMenuEdit(type);
    historyFilter = type;
    await loadData();
    setMenuMessage(type, "", editing
      ? `Perubahan riwayat ${HISTORY_LABELS[type]} tersimpan, tidak dobel.`
      : `Riwayat ${HISTORY_LABELS[type]} tersimpan. Isian menu lain tidak berubah.`);
    showTab(type);
    setMenuSavedLock(type, true);
  } catch (err) {
    const hint = /tj_menu_records|schema cache|does not exist/i.test(err.message || "")
      ? " Database mungkin belum menjalankan migration-tj-menu-history.sql."
      : "";
    setMenuMessage(type, "Gagal menyimpan: " + err.message + hint, "");
    btn.textContent = label;
  } finally {
    menuSaving = false;
    if (!menuSavedLocks.has(type)) {
      btn.disabled = false;
      if (btn.textContent === "Menyimpan…") btn.textContent = `Simpan ${HISTORY_LABELS[type]}`;
    }
  }
}

function startEditMenuRecord(id) {
  const r = menuRecords.find((x) => x.id === id);
  if (!r || !canEditMenuRecord(r)) return;
  const d = r.data || {};
  // Hanya field menu terkait yang dimuat; isian menu lain tidak disentuh.
  if (r.record_type === "settingan") {
    $("fMaterialName").value = d.material_name || "";
    $("fMaterialGsm").value = d.material_gsm || "";
    $("fHeaterTemp").value = d.heater_temperature || "";
    $("fSpeedSmooth").value = d.speed_smooth || "";
  } else if (r.record_type === "cetakan") {
    $("fMoldName").value = d.mold_name || "";
    $("fMoldSize").value = d.mold_size || "";
    setNumberField("fMoldQty", d.mold_qty || 0);
    $("fMoldMaterial").value = d.mold_material || "";
    $("fMoldCondition").value = d.mold_condition || "";
    $("fMoldConditionNotes").value = d.mold_condition_notes || "";
  } else if (r.record_type === "foil") {
    $("fFoilSize").value = d.foil_size || "";
    $("fFoilQty").value = d.foil_qty || "";
    $("fFoilColor").value = d.foil_color || "";
    $("fFoilCode").value = d.foil_code || "";
    setNumberField("fFoilIncoming", d.foil_incoming_qty || 0);
    setNumberField("fFoilUsed", d.foil_used_qty || 0);
    $("fFoilSizeNotes").value = d.foil_size_notes || "";
  } else return;
  setMenuSavedLock(r.record_type, false);
  editingMenuRecord = {
    id: r.id,
    record_type: r.record_type,
    client_request_id: r.client_request_id || newClientRequestId(),
  };
  menuButton(r.record_type).textContent = `Simpan Perubahan ${HISTORY_LABELS[r.record_type]}`;
  menuCancelButton(r.record_type).classList.remove("hidden");
  setMenuMessage(r.record_type, "", "");
  showTab(r.record_type);
  updateFormCalc();
  $("panel-" + r.record_type).scrollIntoView({ behavior: "smooth", block: "start" });
}

async function deleteMenuRecord(id) {
  const r = menuRecords.find((x) => x.id === id);
  if (!r || !isAdmin()) return;
  if (!confirm(`Hapus riwayat ${HISTORY_LABELS[r.record_type]} "${menuRecordTitle(r)}"?`)) return;
  const { error } = await supabaseClient.from("tj_menu_records").delete().eq("id", id);
  if (error) { alert("Gagal menghapus riwayat: " + error.message); return; }
  if (editingMenuRecord?.id === id) clearMenuEdit(r.record_type);
  await loadData();
}

$("saveSettinganBtn").addEventListener("click", () => saveMenuRecord("settingan"));
$("saveCetakanBtn").addEventListener("click", () => saveMenuRecord("cetakan"));
$("saveBtn").addEventListener("click", () => saveMenuRecord("foil"));
$("saveOperatorBtn").addEventListener("click", saveOperatorReport);
for (const type of ["settingan", "cetakan", "foil"]) {
  $("panel-" + type).addEventListener("input", () => {
    if (menuSavedLocks.has(type)) setMenuSavedLock(type, false);
  });
  $("panel-" + type).addEventListener("change", () => {
    if (menuSavedLocks.has(type)) setMenuSavedLock(type, false);
  });
  menuCancelButton(type).addEventListener("click", () => {
    setMenuSavedLock(type, false);
    clearMenuEdit(type);
    setMenuMessage(type, "", "Edit dibatalkan. Riwayat tidak berubah.");
  });
}
// Enter di dalam form menyimpan menu yang sedang aktif saja.
$("reportForm").addEventListener("submit", (event) => {
  event.preventDefault();
  if (activeTab === "operator") saveOperatorReport();
  else saveMenuRecord(activeTab);
});

// ---------- Modal foto ----------
function openPhotoModal(list, index) {
  if (!list.length) return;
  modalPhotos = list;
  modalIndex = Math.min(Math.max(index, 0), list.length - 1);
  showModalPhoto();
  $("photoModal").classList.remove("hidden");
}
function showModalPhoto() {
  const photo = modalPhotos[modalIndex];
  $("modalImg").src = photo?.signedUrl || "";
  $("modalDelete").classList.toggle("hidden", !isAdmin());
}
$("modalClose").addEventListener("click", () => $("photoModal").classList.add("hidden"));
$("modalPrev").addEventListener("click", () => {
  modalIndex = (modalIndex - 1 + modalPhotos.length) % modalPhotos.length;
  showModalPhoto();
});
$("modalNext").addEventListener("click", () => {
  modalIndex = (modalIndex + 1) % modalPhotos.length;
  showModalPhoto();
});
$("modalDelete").addEventListener("click", async () => {
  const photo = modalPhotos[modalIndex];
  if (!photo || !isAdmin()) return;
  if (!confirm("Hapus foto ini?")) return;
  const { error: storageError } = await supabaseClient.storage
    .from("tj-report-photos").remove([photo.storage_path]);
  if (storageError) { alert("Gagal menghapus foto: " + storageError.message); return; }
  const { error } = await supabaseClient.from("tj_report_photos").delete().eq("id", photo.id);
  if (error) { alert("Gagal menghapus data foto: " + error.message); return; }
  $("photoModal").classList.add("hidden");
  await loadData();
  renderPhotoPreview();
});

init().catch(() => {
  showLoginWithError(
    "Aplikasi gagal dimuat. Periksa koneksi internet, lalu muat ulang halaman ini."
  );
});
