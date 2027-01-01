
import express from "express";
import cors from "cors";
import admin from "firebase-admin";
import crypto from "node:crypto";

const app = express();
const PORT = process.env.PORT || 3000;

const ADMIN_UID = "AeoMzbPn4LX6VNgaJ9AzFnZJN9W2";

app.use(cors());
app.use(express.json({ limit: "1mb" }));

// Firebase Admin
try {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  if (!admin.apps.length && serviceAccount) {
    admin.initializeApp({
      credential: admin.credential.cert(JSON.parse(serviceAccount))
    });
    console.log("Firebase Admin initialized");
  }
} catch (e) {
  console.error("Firebase initialization failed:", e.message);
}

const db = () => admin.firestore();
const FieldValue = admin.firestore.FieldValue;

const MIN_DEPOSIT = 100;
const MIN_WITHDRAW = 120;

const depositMethods = ["bkash", "nagad"];
const withdrawMethods = ["bkash", "nagad", "rocket", "upay"];

const methodNames = {
  bkash: "বিকাশ",
  nagad: "নগদ",
  rocket: "রকেট",
  upay: "উপায়"
};

function checkFirebase(req, res, next) {
  if (!admin.apps.length) {
    return res.status(503).json({
      success: false,
      error: "Firebase backend is not configured"
    });
  }
  next();
}

// Firebase login verification
async function verifyUser(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ")
      ? header.slice(7)
      : "";

    if (!token) {
      return res.status(401).json({
        success: false,
        error: "Login required"
      });
    }

    req.user = await admin.auth().verifyIdToken(token);
    next();

  } catch (e) {
    return res.status(401).json({
      success: false,
      error: "Invalid login token"
    });
  }
}

function verifyAdmin(req, res, next) {
  verifyUser(req, res, () => {
    if (req.user.uid !== ADMIN_UID) {
      return res.status(403).json({
        success: false,
        error: "Admin access denied"
      });
    }
    next();
  });
}

const authUser = [checkFirebase, verifyUser];
const authAdmin = [checkFirebase, verifyAdmin];

function validAmount(amount, minimum) {
  return Number.isSafeInteger(amount) && amount >= minimum;
}

function cleanText(value, max = 100) {
  return typeof value === "string"
    ? value.trim().slice(0, max)
    : "";
}

function fail(res, error, status = 400) {
  return res.status(status).json({
    success: false,
    error
  });
}

// Default payment settings
function defaultSettings() {
  return {
    depositMethods: {
      bkash: {
        enabled: false,
        number: "",
        type: "send_money"
      },
      nagad: {
        enabled: false,
        number: "",
        type: "send_money"
      }
    },
    withdrawalMethods: {
      bkash: { enabled: false },
      nagad: { enabled: false },
      rocket: { enabled: false },
      upay: { enabled: false }
    },
    updatedAt: FieldValue.serverTimestamp()
  };
}

// Home
app.get("/", (req, res) => {
  res.json({
    project: "DASH FREELANCER 2.0",
    status: "Backend is running"
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "OK" });
});

// Admin check
app.get("/admin/check", ...authAdmin, (req, res) => {
  res.json({
    success: true,
    message: "Admin verified successfully"
  });
});

// Firebase test
app.get("/admin/firebase-test", ...authAdmin, async (req, res) => {
  try {
    await db().collection("system").doc("connection").set({
      status: "connected",
      project: "DASH FREELANCER 2.0",
      updatedAt: FieldValue.serverTimestamp()
    });

    res.json({
      success: true,
      message: "Firestore connected"
    });
  } catch (e) {
    fail(res, e.message, 500);
  }
});

// =====================================
// PAYMENT SETTINGS
// =====================================

// User reads enabled payment methods
app.get("/user/payment-settings", ...authUser, async (req, res) => {
  try {
    const snap = await db()
      .collection("paymentSettings")
      .doc("main")
      .get();

    const settings = snap.exists
      ? snap.data()
      : defaultSettings();

    const deposits = {};
    const withdrawals = {};

    for (const method of depositMethods) {
      const item = settings.depositMethods?.[method];
      if (item?.enabled) deposits[method] = item;
    }

    for (const method of withdrawMethods) {
      const item = settings.withdrawalMethods?.[method];
      if (item?.enabled) withdrawals[method] = {
        enabled: true
      };
    }

    res.json({
      success: true,
      minimumDeposit: MIN_DEPOSIT,
      minimumWithdraw: MIN_WITHDRAW,
      depositMethods: deposits,
      withdrawalMethods: withdrawals
    });
  } catch (e) {
    fail(res, e.message, 500);
  }
});

// Admin reads all settings
app.get("/admin/payment-settings", ...authAdmin, async (req, res) => {
  try {
    const snap = await db()
      .collection("paymentSettings")
      .doc("main")
      .get();

    res.json({
      success: true,
      settings: snap.exists ? snap.data() : defaultSettings()
    });
  } catch (e) {
    fail(res, e.message, 500);
  }
});

// Admin updates payment settings
app.put("/admin/payment-settings", ...authAdmin, async (req, res) => {
  try {
    const input = req.body || {};
    const deposits = {};
    const withdrawals = {};

    for (const method of depositMethods) {
      const item = input.depositMethods?.[method] || {};
      const type = item.type || "send_money";

      if (!["send_money", "cash_out"].includes(type)) {
        return fail(res, "Invalid deposit payment type");
      }

      deposits[method] = {
        enabled: item.enabled === true,
        number: cleanText(item.number, 30),
        type
      };

      if (deposits[method].enabled && !deposits[method].number) {
        return fail(res, methodNames[method] + " number required");
      }
    }

    for (const method of withdrawMethods) {
      const item = input.withdrawalMethods?.[method] || {};
      withdrawals[method] = {
        enabled: item.enabled === true
      };
    }

    await db().collection("paymentSettings").doc("main").set({
      depositMethods: deposits,
      withdrawalMethods: withdrawals,
      updatedAt: FieldValue.serverTimestamp()
    });

    res.json({
      success: true,
      message: "Payment settings updated"
    });
  } catch (e) {
    fail(res, e.message, 500);
  }
});

// =====================================
// USER DEPOSIT REQUEST
// =====================================

app.post("/user/deposit", ...authUser, async (req, res) => {
  try {
    const uid = req.user.uid;
    const amount = req.body.amount;
    const method = cleanText(req.body.method, 20).toLowerCase();
    const senderNumber = cleanText(req.body.senderNumber, 30);
    const transactionId = cleanText(req.body.transactionId, 80);

    if (!validAmount(amount, MIN_DEPOSIT)) {
      return fail(res, "Minimum deposit is ৳100");
    }

    if (!depositMethods.includes(method)) {
      return fail(res, "Invalid payment method");
    }

    if (!senderNumber || !transactionId) {
      return fail(res, "Sender number and Transaction ID required");
    }

    const settingsSnap = await db()
      .collection("paymentSettings").doc("main").get();

    const payment = settingsSnap.data()?.depositMethods?.[method];

    if (!payment?.enabled || !payment.number) {
      return fail(res, "This deposit method is unavailable");
    }

    const hash = crypto
      .createHash("sha256")
      .update(transactionId.toUpperCase())
      .digest("hex");

    const claimRef = db().collection("paymentTransactionClaims").doc(hash);
    const requestRef = db().collection("depositRequests").doc();
    const ledgerRef = db().collection("transactions").doc();

    await db().runTransaction(async tx => {
      const claim = await tx.get(claimRef);

      if (claim.exists) {
        throw new Error("Transaction ID already used");
      }

      tx.create(claimRef, {
        uid,
        requestId: requestRef.id,
        createdAt: FieldValue.serverTimestamp()
      });

      tx.create(requestRef, {
        uid,
        amount,
        method,
        methodName: methodNames[method],
        paymentType: payment.type,
        receiverNumber: payment.number,
        senderNumber,
        transactionId,
        status: "pending",
        createdAt: FieldValue.serverTimestamp()
      });

      tx.create(ledgerRef, {
        uid,
        type: "deposit",
        amount,
        requestId: requestRef.id,
        status: "pending",
        createdAt: FieldValue.serverTimestamp()
      });
    });

    res.json({
      success: true,
      message: "Deposit request submitted",
      requestId: requestRef.id
    });

  } catch (e) {
    fail(res, e.message, e.message.includes("already used") ? 409 : 500);
  }
});

// =====================================
// USER WITHDRAW REQUEST
// =====================================

app.post("/user/withdraw", ...authUser, async (req, res) => {
  try {
    const uid = req.user.uid;
    const amount = req.body.amount;
    const method = cleanText(req.body.method, 20).toLowerCase();
    const accountNumber = cleanText(req.body.accountNumber, 30);

    if (!validAmount(amount, MIN_WITHDRAW)) {
      return fail(res, "Minimum withdrawal is ৳120");
    }

    if (!withdrawMethods.includes(method)) {
      return fail(res, "Invalid withdrawal method");
    }

    if (!accountNumber) {
      return fail(res, "Your payment number is required");
    }

    const settingsSnap = await db()
      .collection("paymentSettings").doc("main").get();

    if (!settingsSnap.data()?.withdrawalMethods?.[method]?.enabled) {
      return fail(res, "This withdrawal method is unavailable");
    }

    const userRef = db().collection("users").doc(uid);
    const requestRef = db().collection("withdrawRequests").doc();
    const ledgerRef = db().collection("transactions").doc();

    await db().runTransaction(async tx => {
      const userSnap = await tx.get(userRef);

      if (!userSnap.exists) {
        throw new Error("User account not found");
      }

      const balance = Number(userSnap.data().walletBalance || 0);

      if (balance < amount) {
        throw new Error("Insufficient wallet balance");
      }

      // Reserve wallet amount immediately
      tx.update(userRef, {
        walletBalance: balance - amount
      });

      tx.create(requestRef, {
        uid,
        amount,
        method,
        methodName: methodNames[method],
        accountNumber,
        status: "pending",
        createdAt: FieldValue.serverTimestamp()
      });

      tx.create(ledgerRef, {
        uid,
        type: "withdraw",
        amount,
        requestId: requestRef.id,
        status: "pending",
        createdAt: FieldValue.serverTimestamp()
      });
    });

    res.json({
      success: true,
      message: "Withdrawal request submitted",
      requestId: requestRef.id
    });

  } catch (e) {
    fail(res, e.message, 400);
  }
});

// =====================================
// USER TRANSACTION HISTORY
// =====================================

app.get("/user/history", ...authUser, async (req, res) => {
  try {
    const snap = await db()
      .collection("transactions")
      .where("uid", "==", req.user.uid)
      .limit(100)
      .get();

    const history = snap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));

    history.sort((a, b) =>
      (b.createdAt?.toMillis?.() || 0) -
      (a.createdAt?.toMillis?.() || 0)
    );

    res.json({
      success: true,
      history
    });
  } catch (e) {
    fail(res, e.message, 500);
  }
});

// =====================================
// ADMIN: VIEW REQUESTS
// =====================================

app.get("/admin/deposits", ...authAdmin, async (req, res) => {
  try {
    const snap = await db()
      .collection("depositRequests")
      .where("status", "==", "pending")
      .limit(100)
      .get();

    res.json({
      success: true,
      requests: snap.docs.map(d => ({ id: d.id, ...d.data() }))
    });
  } catch (e) {
    fail(res, e.message, 500);
  }
});

app.get("/admin/withdrawals", ...authAdmin, async (req, res) => {
  try {
    const snap = await db()
      .collection("withdrawRequests")
      .where("status", "==", "pending")
      .limit(100)
      .get();

    res.json({
      success: true,
      requests: snap.docs.map(d => ({ id: d.id, ...d.data() }))
    });
  } catch (e) {
    fail(res, e.message, 500);
  }
});

// =====================================
// ADMIN: APPROVE / REJECT DEPOSIT
// =====================================

app.post("/admin/deposits/:id/approve", ...authAdmin, async (req, res) => {
  try {
    const requestRef = db().collection("depositRequests").doc(req.params.id);

    await db().runTransaction(async tx => {
      const requestSnap = await tx.get(requestRef);

      if (!requestSnap.exists) throw new Error("Deposit not found");

      const data = requestSnap.data();

      if (data.status !== "pending") {
        throw new Error("Request already processed");
      }

      const userRef = db().collection("users").doc(data.uid);
      const userSnap = await tx.get(userRef);

      if (!userSnap.exists) throw new Error("User not found");

      const balance = Number(userSnap.data().walletBalance || 0);

      tx.update(userRef, {
        walletBalance: balance + data.amount
      });

      tx.update(requestRef, {
        status: "approved",
        processedAt: FieldValue.serverTimestamp(),
        processedBy: req.user.uid
      });

      const ledgerSnap = await tx.get(
        db().collection("transactions")
          .where("requestId", "==", requestRef.id)
      );

      ledgerSnap.docs.forEach(d => {
        tx.update(d.ref, { status: "approved" });
      });
    });

    res.json({ success: true, message: "Deposit approved" });
  } catch (e) {
    fail(res, e.message, 400);
  }
});

app.post("/admin/deposits/:id/reject", ...authAdmin, async (req, res) => {
  try {
    const ref = db().collection("depositRequests").doc(req.params.id);

    await db().runTransaction(async tx => {
      const snap = await tx.get(ref);

      if (!snap.exists) throw new Error("Deposit not found");
      if (snap.data().status !== "pending") {
        throw new Error("Request already processed");
      }

      tx.update(ref, {
        status: "rejected",
        processedAt: FieldValue.serverTimestamp(),
        processedBy: req.user.uid,
        rejectReason: cleanText(req.body.reason, 200)
      });

      const ledger = await tx.get(
        db().collection("transactions")
          .where("requestId", "==", ref.id)
      );

      ledger.docs.forEach(d => {
        tx.update(d.ref, { status: "rejected" });
      });
    });

    res.json({ success: true, message: "Deposit rejected" });
  } catch (e) {
    fail(res, e.message, 400);
  }
});

// =====================================
// ADMIN: APPROVE / REJECT WITHDRAW
// =====================================

app.post("/admin/withdrawals/:id/approve", ...authAdmin, async (req, res) => {
  try {
    const ref = db().collection("withdrawRequests").doc(req.params.id);

    await db().runTransaction(async tx => {
      const snap = await tx.get(ref);

      if (!snap.exists) throw new Error("Withdrawal not found");
      if (snap.data().status !== "pending") {
        throw new Error("Request already processed");
      }

      tx.update(ref, {
        status: "approved",
        processedAt: FieldValue.serverTimestamp(),
        processedBy: req.user.uid
      });

      const ledger = await tx.get(
        db().collection("transactions")
          .where("requestId", "==", ref.id)
      );

      ledger.docs.forEach(d => {
        tx.update(d.ref, { status: "approved" });
      });
    });

    res.json({ success: true, message: "Withdrawal approved" });
  } catch (e) {
    fail(res, e.message, 400);
  }
});

app.post("/admin/withdrawals/:id/reject", ...authAdmin, async (req, res) => {
  try {
    const ref = db().collection("withdrawRequests").doc(req.params.id);

    await db().runTransaction(async tx => {
      const snap = await tx.get(ref);

      if (!snap.exists) throw new Error("Withdrawal not found");

      const data = snap.data();

      if (data.status !== "pending") {
        throw new Error("Request already processed");
      }

      const userRef = db().collection("users").doc(data.uid);
      const userSnap = await tx.get(userRef);

      if (!userSnap.exists) throw new Error("User not found");

      const balance = Number(userSnap.data().walletBalance || 0);

      // Return reserved amount
      tx.update(userRef, {
        walletBalance: balance + data.amount
      });

      tx.update(ref, {
        status: "rejected",
        processedAt: FieldValue.serverTimestamp(),
        processedBy: req.user.uid,
        rejectReason: cleanText(req.body.reason, 200)
      });

      const ledger = await tx.get(
        db().collection("transactions")
          .where("requestId", "==", ref.id)
      );

      ledger.docs.forEach(d => {
        tx.update(d.ref, { status: "rejected" });
      });
    });

    res.json({ success: true, message: "Withdrawal rejected; balance refunded" });
  } catch (e) {
    fail(res, e.message, 400);
  }
});

// Start
app.listen(PORT, () => {
  console.log("DASH FREELANCER 2.0 Backend running on port " + PORT);
});
