
import express from "express";
import cors from "cors";
import admin from "firebase-admin";
import crypto from "crypto";

const app = express();
const PORT = process.env.PORT || 3000;

const ADMIN_UID = "AeoMzbPn4LX6VNgaJ9AzFnZJN9W2";
const MIN_DEPOSIT = 100;
const MIN_WITHDRAW = 120;

app.use(cors());
app.use(express.json({ limit: "10mb" }));

// FIREBASE
if (!admin.apps.length) {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is missing");

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(raw))
  });
}

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

// HELPERS
function success(res, data = {}) {
  return res.json({ success: true, ...data });
}

function sendError(res, error, status = 400) {
  return res.status(status).json({
    success: false,
    error: error?.message || String(error)
  });
}

function clean(value, max = 500) {
  return String(value ?? "").trim().slice(0, max);
}

function validAmount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function requestData(snap) {
  return { id: snap.id, ...snap.data() };
}

async function verifyUser(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";

    if (!token) {
      return res.status(401).json({
        success: false,
        error: "Login required"
      });
    }

    req.user = await admin.auth().verifyIdToken(token);
    next();
  } catch {
    return res.status(401).json({
      success: false,
      error: "Invalid or expired login"
    });
  }
}

function verifyAdmin(req, res, next) {
  if (!req.user || req.user.uid !== ADMIN_UID) {
    return res.status(403).json({
      success: false,
      error: "Admin access denied"
    });
  }
  next();
}

const userAuth = [verifyUser];
const adminAuth = [verifyUser, verifyAdmin];

async function logAdminAction(req, action, details = {}) {
  await db.collection("adminActivity").add({
    adminUid: req.user.uid,
    action,
    details,
    createdAt: FieldValue.serverTimestamp()
  });
}

async function getSettings() {
  const snap = await db.collection("paymentSettings").doc("main").get();

  if (snap.exists) return snap.data();

  return {
    depositMethods: {
      bkash: { enabled: false, number: "", type: "send_money" },
      nagad: { enabled: false, number: "", type: "send_money" }
    },
    withdrawalMethods: {
      bkash: { enabled: false },
      nagad: { enabled: false },
      rocket: { enabled: false },
      upay: { enabled: false }
    }
  };
}

// SLOT MANAGEMENT
const SLOT_NAMES = [
  "referral",
  "task",
  "business",
  "courseSale",
  "monthlySalary"
];

const SLOT_PRICES = {
  referral: 200,
  task: 100,
  business: 100,
  courseSale: 100
};

const DEFAULT_SLOTS = {
  referral: { status: "comingSoon" },
  task: { status: "comingSoon" },
  business: { status: "comingSoon" },
  courseSale: { status: "comingSoon" },
  monthlySalary: { status: "comingSoon" }
};

function normalizeSlots(data = {}) {
  const result = {};

  for (const name of SLOT_NAMES) {
    let value = data[name];

    if (name === "courseSale" && !value) {
      value = data.course;
    }

    let status = value?.status ?? value;
    status = String(status || "comingSoon").toLowerCase();

    if (["active", "enabled", "open", "available"].includes(status)) {
      status = "active";
    } else if (["inactive", "disabled", "closed", "off"].includes(status)) {
      status = "inactive";
    } else {
      status = "comingSoon";
    }

    result[name] = {
      status,
      ...(value?.updatedAt ? { updatedAt: value.updatedAt } : {})
    };
  }

  return result;
}

async function readGlobalSlots() {
  const snap = await db.collection("slotSettings").doc("main").get();
  return snap.exists ? normalizeSlots(snap.data()) : DEFAULT_SLOTS;
}

function ownsSlot(userData, slot) {
  const owned = userData?.slots?.[slot] || {};
  return owned.purchased === true || owned.status === "active";
}

async function requireOwnedSlot(uid, slot) {
  const snap = await db.collection("users").doc(uid).get();

  if (!snap.exists) throw new Error("User profile not found");
  if (!ownsSlot(snap.data(), slot)) {
    throw new Error(`আগে ${slot} Slot কিনে Active করুন`);
  }

  return snap.data();
}

function makeReferralCode() {
  return "DF" + crypto.randomBytes(5).toString("hex").toUpperCase();
}

async function createUniqueReferralCode(tx, uid) {
  for (let i = 0; i < 10; i++) {
    const code = makeReferralCode();
    const ref = db.collection("referralCodes").doc(code);
    const snap = await tx.get(ref);

    if (!snap.exists) {
      return { code, ref };
    }
  }

  throw new Error("Referral Code তৈরি করা যায়নি। আবার চেষ্টা করুন।");
}

// BASIC
app.get("/", (req, res) => {
  res.json({
    name: "DASH FREELANCER 2.0",
    status: "Running"
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "OK" });
});

app.get("/admin/check", ...adminAuth, (req, res) => {
  success(res, { verified: true, uid: req.user.uid });
});

app.get("/admin/firebase-test", ...adminAuth, async (req, res) => {
  try {
    await db.collection("system").doc("connectionTest").get();
    success(res, { firebase: "connected" });
  } catch (e) {
    sendError(res, e, 500);
  }
});

// PAYMENT SETTINGS
app.get("/user/payment-settings", ...userAuth, async (req, res) => {
  try {
    success(res, { settings: await getSettings() });
  } catch (e) {
    sendError(res, e, 500);
  }
});

app.get("/admin/payment-settings", ...adminAuth, async (req, res) => {
  try {
    success(res, { settings: await getSettings() });
  } catch (e) {
    sendError(res, e, 500);
  }
});

app.put("/admin/payment-settings", ...adminAuth, async (req, res) => {
  try {
    const body = req.body || {};

    await db.collection("paymentSettings").doc("main").set({
      depositMethods: body.depositMethods || {},
      withdrawalMethods: body.withdrawalMethods || {},
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: req.user.uid
    }, { merge: true });

    await logAdminAction(req, "payment_settings_updated");
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

// REFERRAL: VALIDATE AND LOCK SPONSOR
// User HTML registration-এর পর এই API দিয়ে Sponsor যুক্ত করবে।
app.post("/user/referral/attach", ...userAuth, async (req, res) => {
  try {
    const code = clean(req.body.code, 30).toUpperCase();
    if (!code) throw new Error("Sponsor Code লিখুন");

    const userRef = db.collection("users").doc(req.user.uid);
    const codeRef = db.collection("referralCodes").doc(code);

    await db.runTransaction(async tx => {
      const [userSnap, codeSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(codeRef)
      ]);

      if (!userSnap.exists) throw new Error("User profile not found");
      if (!codeSnap.exists) throw new Error("Sponsor Code সঠিক নয়");

      const user = userSnap.data();
      const sponsor = codeSnap.data();

      if (user.sponsorUid || user.sponsorCode) {
        throw new Error("Sponsor Code আগে থেকেই যুক্ত আছে");
      }

      if (!sponsor.uid || sponsor.uid === req.user.uid) {
        throw new Error("নিজের Referral Code ব্যবহার করা যাবে না");
      }

      if (sponsor.active !== true) {
        throw new Error("এই Referral Code বর্তমানে Active নয়");
      }

      const sponsorRef = db.collection("users").doc(sponsor.uid);
      const sponsorSnap = await tx.get(sponsorRef);

      if (!sponsorSnap.exists || !ownsSlot(sponsorSnap.data(), "referral")) {
        throw new Error("Sponsor-এর Referral Slot Active নেই");
      }

      tx.update(userRef, {
        sponsorCode: code,
        sponsorUid: sponsor.uid,
        sponsorLocked: true,
        updatedAt: FieldValue.serverTimestamp()
      });

      tx.set(db.collection("teamMembers").doc(req.user.uid), {
        uid: req.user.uid,
        sponsorUid: sponsor.uid,
        sponsorCode: code,
        createdAt: FieldValue.serverTimestamp()
      });
    });

    success(res, {
      message: "Sponsor Code স্থায়ীভাবে যুক্ত হয়েছে"
    });
  } catch (e) {
    sendError(res, e);
  }
});

// DEPOSIT
app.post("/user/deposit", ...userAuth, async (req, res) => {
  try {
    const amount = validAmount(req.body.amount);
    const method = clean(req.body.method, 20).toLowerCase();
    const senderNumber = clean(req.body.senderNumber, 30);
    const transactionId = clean(
      req.body.transactionId || req.body.trxId,
      100
    );

    if (amount < MIN_DEPOSIT) throw new Error("Minimum deposit is ৳100");
    if (!["bkash", "nagad"].includes(method)) {
      throw new Error("Invalid deposit method");
    }
    if (!senderNumber || !transactionId) {
      throw new Error("Sender number and Transaction ID required");
    }

    const settings = await getSettings();
    if (!settings.depositMethods?.[method]?.enabled) {
      throw new Error("This deposit method is inactive");
    }

    const hash = crypto.createHash("sha256")
      .update(transactionId.toLowerCase())
      .digest("hex");

    const claimRef = db.collection("paymentTransactionClaims").doc(hash);
    const requestRef = db.collection("depositRequests").doc();

    await db.runTransaction(async tx => {
      const claim = await tx.get(claimRef);
      if (claim.exists) {
        throw new Error("This Transaction ID has already been used");
      }

      tx.create(claimRef, {
        uid: req.user.uid,
        requestId: requestRef.id,
        createdAt: FieldValue.serverTimestamp()
      });

      tx.create(requestRef, {
        uid: req.user.uid,
        amount,
        method,
        senderNumber,
        transactionId,
        status: "pending",
        createdAt: FieldValue.serverTimestamp()
      });
    });

    success(res, { requestId: requestRef.id });
  } catch (e) {
    sendError(res, e);
  }
});

// WITHDRAW
app.post("/user/withdraw", ...userAuth, async (req, res) => {
  try {
    const amount = validAmount(req.body.amount);
    const method = clean(req.body.method, 20).toLowerCase();
    const accountNumber = clean(req.body.accountNumber, 40);

    if (amount < MIN_WITHDRAW) {
      throw new Error("Minimum withdrawal is ৳120");
    }
    if (!["bkash", "nagad", "rocket", "upay"].includes(method)) {
      throw new Error("Invalid withdrawal method");
    }
    if (!accountNumber) throw new Error("Account number required");

    const settings = await getSettings();
    if (!settings.withdrawalMethods?.[method]?.enabled) {
      throw new Error("This withdrawal method is inactive");
    }

    const userRef = db.collection("users").doc(req.user.uid);
    const requestRef = db.collection("withdrawRequests").doc();
    const transactionRef = db.collection("transactions").doc();

    await db.runTransaction(async tx => {
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists) throw new Error("User profile not found");

      const balance = Number(userSnap.data().walletBalance || 0);
      if (balance < amount) throw new Error("Insufficient balance");

      tx.update(userRef, { walletBalance: balance - amount });

      tx.create(requestRef, {
        uid: req.user.uid,
        amount,
        method,
        accountNumber,
        status: "pending",
        createdAt: FieldValue.serverTimestamp()
      });

      tx.create(transactionRef, {
        uid: req.user.uid,
        type: "withdrawal",
        amount,
        status: "pending",
        requestId: requestRef.id,
        createdAt: FieldValue.serverTimestamp()
      });
    });

    success(res, { requestId: requestRef.id });
  } catch (e) {
    sendError(res, e);
  }
});

// USER HISTORY
app.get("/user/history", ...userAuth, async (req, res) => {
  try {
    const snap = await db.collection("transactions")
      .where("uid", "==", req.user.uid)
      .limit(100)
      .get();

    const transactions = snap.docs.map(requestData);
    transactions.sort((a, b) =>
      (b.createdAt?._seconds || 0) - (a.createdAt?._seconds || 0)
    );

    success(res, { transactions });
  } catch (e) {
    sendError(res, e, 500);
  }
});

// ADMIN DEPOSIT / WITHDRAW LIST
app.get("/admin/deposits", ...adminAuth, async (req, res) => {
  try {
    const snap = await db.collection("depositRequests").limit(200).get();
    const requests = snap.docs.map(requestData).sort((a, b) =>
      (b.createdAt?._seconds || 0) - (a.createdAt?._seconds || 0)
    );
    success(res, { requests });
  } catch (e) {
    sendError(res, e, 500);
  }
});

app.get("/admin/withdrawals", ...adminAuth, async (req, res) => {
  try {
    const snap = await db.collection("withdrawRequests").limit(200).get();
    const requests = snap.docs.map(requestData).sort((a, b) =>
      (b.createdAt?._seconds || 0) - (a.createdAt?._seconds || 0)
    );
    success(res, { requests });
  } catch (e) {
    sendError(res, e, 500);
  }
});

// APPROVE / REJECT DEPOSIT
app.post("/admin/deposits/:id/approve", ...adminAuth, async (req, res) => {
  try {
    const ref = db.collection("depositRequests").doc(req.params.id);

    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error("Deposit request not found");

      const data = snap.data();
      if (data.status !== "pending") {
        throw new Error("Request already processed");
      }

      const userRef = db.collection("users").doc(data.uid);
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists) throw new Error("User not found");

      const balance = Number(userSnap.data().walletBalance || 0);
      const amount = Number(data.amount);

      tx.update(userRef, { walletBalance: balance + amount });
      tx.update(ref, {
        status: "approved",
        processedAt: FieldValue.serverTimestamp(),
        processedBy: req.user.uid
      });

      tx.create(db.collection("transactions").doc(), {
        uid: data.uid,
        type: "deposit",
        amount,
        status: "approved",
        requestId: ref.id,
        createdAt: FieldValue.serverTimestamp()
      });
    });

    await logAdminAction(req, "deposit_approved", {
      requestId: req.params.id
    });
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

app.post("/admin/deposits/:id/reject", ...adminAuth, async (req, res) => {
  try {
    const ref = db.collection("depositRequests").doc(req.params.id);

    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error("Deposit request not found");
      if (snap.data().status !== "pending") {
        throw new Error("Request already processed");
      }

      tx.update(ref, {
        status: "rejected",
        reason: clean(req.body.reason, 300),
        processedAt: FieldValue.serverTimestamp(),
        processedBy: req.user.uid
      });
    });

    await logAdminAction(req, "deposit_rejected", {
      requestId: req.params.id
    });
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

// APPROVE / REJECT WITHDRAW
app.post("/admin/withdrawals/:id/approve", ...adminAuth, async (req, res) => {
  try {
    const ref = db.collection("withdrawRequests").doc(req.params.id);

    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error("Withdrawal request not found");
      if (snap.data().status !== "pending") {
        throw new Error("Request already processed");
      }

      tx.update(ref, {
        status: "approved",
        processedAt: FieldValue.serverTimestamp(),
        processedBy: req.user.uid
      });

      tx.create(db.collection("transactions").doc(), {
        uid: snap.data().uid,
        type: "withdrawal",
        amount: Number(snap.data().amount),
        status: "approved",
        requestId: ref.id,
        createdAt: FieldValue.serverTimestamp()
      });
    });

    await logAdminAction(req, "withdrawal_approved", {
      requestId: req.params.id
    });
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

app.post("/admin/withdrawals/:id/reject", ...adminAuth, async (req, res) => {
  try {
    const ref = db.collection("withdrawRequests").doc(req.params.id);

    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error("Withdrawal request not found");

      const data = snap.data();
      if (data.status !== "pending") {
        throw new Error("Request already processed");
      }

      const userRef = db.collection("users").doc(data.uid);
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists) throw new Error("User not found");

      const balance = Number(userSnap.data().walletBalance || 0);

      tx.update(userRef, {
        walletBalance: balance + Number(data.amount)
      });

      tx.update(ref, {
        status: "rejected",
        reason: clean(req.body.reason, 300),
        processedAt: FieldValue.serverTimestamp(),
        processedBy: req.user.uid
      });

      tx.create(db.collection("transactions").doc(), {
        uid: data.uid,
        type: "withdrawal_refund",
        amount: Number(data.amount),
        status: "approved",
        requestId: ref.id,
        createdAt: FieldValue.serverTimestamp()
      });
    });

    await logAdminAction(req, "withdrawal_rejected", {
      requestId: req.params.id
    });
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

// ADMIN DASHBOARD
app.get("/admin/dashboard", ...adminAuth, async (req, res) => {
  try {
    const [users, deposits, withdrawals] = await Promise.all([
      db.collection("users").get(),
      db.collection("depositRequests").get(),
      db.collection("withdrawRequests").get()
    ]);

    let totalBalance = 0;
    let activeUsers = 0;

    users.docs.forEach(doc => {
      const u = doc.data();
      totalBalance += Number(u.walletBalance || 0);
      if (u.status !== "blocked") activeUsers++;
    });

    success(res, {
      totalUsers: users.size,
      activeUsers,
      blockedUsers: users.size - activeUsers,
      totalBalance,
      pendingDeposits: deposits.docs.filter(d =>
        d.data().status === "pending"
      ).length,
      pendingWithdrawals: withdrawals.docs.filter(d =>
        d.data().status === "pending"
      ).length
    });
  } catch (e) {
    sendError(res, e, 500);
  }
});

// USER MANAGEMENT
app.get("/admin/users", ...adminAuth, async (req, res) => {
  try {
    const search = clean(req.query.search, 100).toLowerCase();
    const snap = await db.collection("users").limit(300).get();

    let users = snap.docs.map(requestData);

    if (search) {
      users = users.filter(u =>
        [u.fullName, u.username, u.email, u.phone, u.uid]
          .some(v => String(v || "").toLowerCase().includes(search))
      );
    }

    success(res, { users });
  } catch (e) {
    sendError(res, e, 500);
  }
});

app.post("/admin/users/:uid/balance", ...adminAuth, async (req, res) => {
  try {
    const amount = Number(req.body.amount);
    const action = clean(req.body.action, 10);
    const note = clean(req.body.note, 300);

    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error("Invalid amount");
    }
    if (!["add", "deduct"].includes(action)) {
      throw new Error("Action must be add or deduct");
    }

    const ref = db.collection("users").doc(req.params.uid);

    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error("User not found");

      const oldBalance = Number(snap.data().walletBalance || 0);
      const newBalance = action === "add"
        ? oldBalance + amount
        : oldBalance - amount;

      if (newBalance < 0) throw new Error("Insufficient user balance");

      tx.update(ref, { walletBalance: newBalance });

      tx.create(db.collection("transactions").doc(), {
        uid: req.params.uid,
        type: action === "add" ? "admin_credit" : "admin_debit",
        amount,
        status: "approved",
        note,
        adminUid: req.user.uid,
        createdAt: FieldValue.serverTimestamp()
      });
    });

    await logAdminAction(req, "user_balance_changed", {
      uid: req.params.uid, amount, action
    });
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

app.post("/admin/users/:uid/status", ...adminAuth, async (req, res) => {
  try {
    const status = clean(req.body.status, 20);
    if (!["active", "blocked"].includes(status)) {
      throw new Error("Status must be active or blocked");
    }

    await db.collection("users").doc(req.params.uid).update({
      status,
      updatedAt: FieldValue.serverTimestamp()
    });

    await logAdminAction(req, "user_status_changed", {
      uid: req.params.uid, status
    });
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

// ADMIN SLOT SETTINGS
app.get("/admin/slots", ...adminAuth, async (req, res) => {
  try {
    success(res, { slots: await readGlobalSlots() });
  } catch (e) {
    sendError(res, e, 500);
  }
});

app.put("/admin/slots/:slot", ...adminAuth, async (req, res) => {
  try {
    let slot = clean(req.params.slot, 40);
    if (slot === "course") slot = "courseSale";

    const status = clean(req.body.status, 20);

    if (!SLOT_NAMES.includes(slot)) {
      throw new Error("Invalid slot: " + slot);
    }
    if (!["active", "inactive", "comingSoon"].includes(status)) {
      throw new Error("Invalid slot status");
    }

    await db.collection("slotSettings").doc("main").set({
      [slot]: {
        status,
        updatedAt: FieldValue.serverTimestamp()
      },
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: req.user.uid
    }, { merge: true });

    await logAdminAction(req, "slot_status_changed", { slot, status });
    success(res, { slots: await readGlobalSlots() });
  } catch (e) {
    sendError(res, e);
  }
});

// USER SLOT STATUS
app.get("/user/slots", ...userAuth, async (req, res) => {
  try {
    const [globalSlots, userSnap] = await Promise.all([
      readGlobalSlots(),
      db.collection("users").doc(req.user.uid).get()
    ]);

    if (!userSnap.exists) throw new Error("User profile not found");

    const userData = userSnap.data();
    const ownedSlots = userData.slots || {};
    const slots = {};

    for (const name of SLOT_NAMES) {
      const owned = ownedSlots[name] || {};
      const purchased = ownsSlot(userData, name);

      slots[name] = {
        status: globalSlots[name].status,
        purchased,
        userStatus: purchased ? "active" : "inactive",
        price: SLOT_PRICES[name] || 0
      };
    }

    success(res, {
      slots,
      walletBalance: Number(userData.walletBalance || 0),
      referralCode: ownsSlot(userData, "referral")
        ? userData.referralCode || ""
        : ""
    });
  } catch (e) {
    sendError(res, e, 500);
  }
});

// BUY WORK SLOT
app.post("/user/slots/:slot/purchase", ...userAuth, async (req, res) => {
  try {
    let slot = clean(req.params.slot, 40);
    if (slot === "course") slot = "courseSale";

    if (!Object.prototype.hasOwnProperty.call(SLOT_PRICES, slot)) {
      throw new Error("This slot cannot be purchased");
    }

    const price = SLOT_PRICES[slot];
    const userRef = db.collection("users").doc(req.user.uid);
    const settingsRef = db.collection("slotSettings").doc("main");
    const transactionRef = db.collection("transactions").doc();

    let newBalance = 0;
    let createdCode = "";

    await db.runTransaction(async tx => {
      const [userSnap, settingsSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(settingsRef)
      ]);

      if (!userSnap.exists) throw new Error("User profile not found");

      const userData = userSnap.data();
      const globalSlots = settingsSnap.exists
        ? normalizeSlots(settingsSnap.data())
        : DEFAULT_SLOTS;

      if (globalSlots[slot].status !== "active") {
        throw new Error("এই স্লটটি বর্তমানে কেনার জন্য চালু নেই");
      }

      if (ownsSlot(userData, slot)) {
        throw new Error("আপনি এই স্লটটি ইতিমধ্যে কিনেছেন");
      }

      const balance = Number(userData.walletBalance || 0);
      if (balance < price) {
        throw new Error(
          `পর্যাপ্ত ব্যালেন্স নেই। প্রয়োজন ৳${price}, আপনার ব্যালেন্স ৳${balance}`
        );
      }

      newBalance = balance - price;

      const updates = {
        walletBalance: newBalance,
        [`slots.${slot}`]: {
          status: "active",
          purchased: true,
          price,
          purchasedAt: FieldValue.serverTimestamp()
        }
      };

      // Referral Slot কেনার সময়ই Referral Code তৈরি হবে।
      if (slot === "referral") {
        const { code, ref } = await createUniqueReferralCode(
          tx,
          req.user.uid
        );

        createdCode = code;

        updates.referralCode = code;
        updates.referralUnlocked = true;
        updates.referralStatus = "active";

        tx.create(ref, {
          uid: req.user.uid,
          code,
          active: true,
          createdAt: FieldValue.serverTimestamp()
        });
      }

      tx.update(userRef, updates);

      tx.create(transactionRef, {
        uid: req.user.uid,
        type: "slot_purchase",
        slot,
        amount: price,
        status: "approved",
        description: `${slot} slot purchase`,
        createdAt: FieldValue.serverTimestamp()
      });
    });

    success(res, {
      message: slot === "referral"
        ? "Referral Slot Active হয়েছে। আপনার Referral Code তৈরি হয়েছে।"
        : "স্লট সফলভাবে চালু হয়েছে",
      slot,
      price,
      walletBalance: newBalance,
      referralCode: createdCode
    });
  } catch (e) {
    sendError(res, e);
  }
});

// TASKS - REQUIRE TASK SLOT
app.get("/user/tasks", ...userAuth, async (req, res) => {
  try {
    await requireOwnedSlot(req.user.uid, "task");

    const snap = await db.collection("tasks")
      .where("enabled", "==", true)
      .limit(100)
      .get();

    success(res, { tasks: snap.docs.map(requestData) });
  } catch (e) {
    sendError(res, e);
  }
});

app.get("/admin/tasks", ...adminAuth, async (req, res) => {
  try {
    const snap = await db.collection("tasks").limit(200).get();
    success(res, { tasks: snap.docs.map(requestData) });
  } catch (e) {
    sendError(res, e, 500);
  }
});

app.post("/admin/tasks", ...adminAuth, async (req, res) => {
  try {
    const title = clean(req.body.title, 150);
    const url = clean(req.body.url, 1000);
    const price = validAmount(req.body.price);

    if (!title || !url || !price) {
      throw new Error("Title, URL and price are required");
    }

    const ref = await db.collection("tasks").add({
      title, url, price,
      enabled: req.body.enabled !== false,
      createdAt: FieldValue.serverTimestamp()
    });

    await logAdminAction(req, "task_created", { id: ref.id });
    success(res, { id: ref.id });
  } catch (e) {
    sendError(res, e);
  }
});

app.put("/admin/tasks/:id", ...adminAuth, async (req, res) => {
  try {
    const updates = {};
    if (req.body.title !== undefined) updates.title = clean(req.body.title, 150);
    if (req.body.url !== undefined) updates.url = clean(req.body.url, 1000);
    if (req.body.price !== undefined) updates.price = validAmount(req.body.price);
    if (req.body.enabled !== undefined) updates.enabled = !!req.body.enabled;

    updates.updatedAt = FieldValue.serverTimestamp();
    await db.collection("tasks").doc(req.params.id).update(updates);
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

app.delete("/admin/tasks/:id", ...adminAuth, async (req, res) => {
  try {
    await db.collection("tasks").doc(req.params.id).delete();
    await logAdminAction(req, "task_deleted", { id: req.params.id });
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

// BUSINESS PRODUCTS - REQUIRE BUSINESS SLOT
app.get("/user/products", ...userAuth, async (req, res) => {
  try {
    await requireOwnedSlot(req.user.uid, "business");

    const snap = await db.collection("products")
      .where("enabled", "==", true)
      .limit(100)
      .get();

    success(res, { products: snap.docs.map(requestData) });
  } catch (e) {
    sendError(res, e);
  }
});

app.get("/admin/products", ...adminAuth, async (req, res) => {
  try {
    const snap = await db.collection("products").limit(200).get();
    success(res, { products: snap.docs.map(requestData) });
  } catch (e) {
    sendError(res, e, 500);
  }
});

app.post("/admin/products", ...adminAuth, async (req, res) => {
  try {
    const title = clean(req.body.title, 150);
    const description = clean(req.body.description, 2000);
    const price = validAmount(req.body.price);
    const cost = validAmount(req.body.cost);
    const imageUrl = clean(req.body.imageUrl, 2000);

    if (!title || !price) {
      throw new Error("Product title and price required");
    }

    const ref = await db.collection("products").add({
      title, description, price, cost, imageUrl,
      enabled: req.body.enabled !== false,
      createdAt: FieldValue.serverTimestamp()
    });

    success(res, { id: ref.id });
  } catch (e) {
    sendError(res, e);
  }
});

app.put("/admin/products/:id", ...adminAuth, async (req, res) => {
  try {
    const updates = {};

    for (const key of ["title", "description", "imageUrl"]) {
      if (req.body[key] !== undefined) {
        updates[key] = clean(req.body[key], 2000);
      }
    }

    for (const key of ["price", "cost"]) {
      if (req.body[key] !== undefined) {
        updates[key] = validAmount(req.body[key]);
      }
    }

    if (req.body.enabled !== undefined) updates.enabled = !!req.body.enabled;
    updates.updatedAt = FieldValue.serverTimestamp();

    await db.collection("products").doc(req.params.id).update(updates);
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

app.delete("/admin/products/:id", ...adminAuth, async (req, res) => {
  try {
    await db.collection("products").doc(req.params.id).delete();
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

// COURSES - REQUIRE COURSE SALE SLOT
app.get("/user/courses", ...userAuth, async (req, res) => {
  try {
    await requireOwnedSlot(req.user.uid, "courseSale");

    const snap = await db.collection("courses")
      .where("enabled", "==", true)
      .limit(100)
      .get();

    success(res, { courses: snap.docs.map(requestData) });
  } catch (e) {
    sendError(res, e);
  }
});

app.get("/admin/courses", ...adminAuth, async (req, res) => {
  try {
    const snap = await db.collection("courses").limit(200).get();
    success(res, { courses: snap.docs.map(requestData) });
  } catch (e) {
    sendError(res, e, 500);
  }
});

app.post("/admin/courses", ...adminAuth, async (req, res) => {
  try {
    const title = clean(req.body.title, 150);
    const description = clean(req.body.description, 2000);
    const price = validAmount(req.body.price);
    const imageUrl = clean(req.body.imageUrl, 2000);

    if (!title || !price) {
      throw new Error("Course title and price required");
    }

    const ref = await db.collection("courses").add({
      title, description, price, imageUrl,
      enabled: req.body.enabled !== false,
      createdAt: FieldValue.serverTimestamp()
    });

    success(res, { id: ref.id });
  } catch (e) {
    sendError(res, e);
  }
});

app.put("/admin/courses/:id", ...adminAuth, async (req, res) => {
  try {
    const updates = {};

    for (const key of ["title", "description", "imageUrl"]) {
      if (req.body[key] !== undefined) {
        updates[key] = clean(req.body[key], 2000);
      }
    }

    if (req.body.price !== undefined) {
      updates.price = validAmount(req.body.price);
    }
    if (req.body.enabled !== undefined) {
      updates.enabled = !!req.body.enabled;
    }

    updates.updatedAt = FieldValue.serverTimestamp();
    await db.collection("courses").doc(req.params.id).update(updates);
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

app.delete("/admin/courses/:id", ...adminAuth, async (req, res) => {
  try {
    await db.collection("courses").doc(req.params.id).delete();
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

// TELEGRAM SUPPORT
app.get("/user/support", ...userAuth, async (req, res) => {
  try {
    const snap = await db.collection("systemSettings").doc("support").get();
    success(res, {
      telegramUrl: snap.exists ? snap.data().telegramUrl || "" : ""
    });
  } catch (e) {
    sendError(res, e);
  }
});

app.get("/admin/support", ...adminAuth, async (req, res) => {
  try {
    const snap = await db.collection("systemSettings").doc("support").get();
    success(res, {
      telegramUrl: snap.exists ? snap.data().telegramUrl || "" : ""
    });
  } catch (e) {
    sendError(res, e);
  }
});

app.put("/admin/support", ...adminAuth, async (req, res) => {
  try {
    const telegramUrl = clean(req.body.telegramUrl, 1000);

    if (telegramUrl && !/^https:\/\/t\.me\//i.test(telegramUrl)) {
      throw new Error("Telegram link must start with https://t.me/");
    }

    await db.collection("systemSettings").doc("support").set({
      telegramUrl,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    await logAdminAction(req, "support_link_updated");
    success(res);
  } catch (e) {
    sendError(res, e);
  }
});

// ADMIN ACTIVITY
app.get("/admin/activity", ...adminAuth, async (req, res) => {
  try {
    const snap = await db.collection("adminActivity").limit(100).get();

    const activities = snap.docs.map(requestData).sort((a, b) =>
      (b.createdAt?._seconds || 0) - (a.createdAt?._seconds || 0)
    );

    success(res, { activities });
  } catch (e) {
    sendError(res, e, 500);
  }
});

// NOT FOUND
app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: "API route not found"
  });
});

app.listen(PORT, () => {
  console.log(`DASH FREELANCER 2.0 backend running on port ${PORT}`);
});
