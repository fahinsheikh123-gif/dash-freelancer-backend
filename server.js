import express from "express";
import cors from "cors";
import admin from "firebase-admin";

const app = express();
const PORT = process.env.PORT || 3000;

const ADMIN_UID = "AeoMzbPn4LX6VNgaJ9AzFnZJN9W2";

app.use(cors());
app.use(express.json({ limit: "1mb" }));

// Firebase initialization
try {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  if (serviceAccount) {
    admin.initializeApp({
      credential: admin.credential.cert(
        JSON.parse(serviceAccount)
      )
    });

    console.log("Firebase Admin initialized");
  } else {
    console.error("Firebase service account is missing");
  }
} catch (error) {
  console.error("Firebase initialization failed:", error.message);
}

// Home
app.get("/", (req, res) => {
  res.json({
    project: "DASH FREELANCER 2.0",
    status: "Backend is running"
  });
});

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "OK" });
});

// Admin verification
async function verifyAdmin(req, res, next) {
  try {
    if (!admin.apps.length) {
      return res.status(503).json({
        success: false,
        error: "Firebase backend is not configured"
      });
    }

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

    const decoded = await admin.auth().verifyIdToken(token);

    if (decoded.uid !== ADMIN_UID) {
      return res.status(403).json({
        success: false,
        error: "Admin access denied"
      });
    }

    req.admin = decoded;
    next();

  } catch (error) {
    console.error("Admin verification failed:", error.message);

    return res.status(401).json({
      success: false,
      error: "Invalid login token"
    });
  }
}

// Admin check
app.get("/admin/check", verifyAdmin, (req, res) => {
  res.json({
    success: true,
    message: "Admin verified successfully"
  });
});

// Firebase Firestore connection test
app.get("/admin/firebase-test", verifyAdmin, async (req, res) => {
  try {
    await admin.firestore()
      .collection("system")
      .doc("connection")
      .set({
        status: "connected",
        project: "DASH FREELANCER 2.0",
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

    res.json({
      success: true,
      message: "Firebase Firestore connected successfully"
    });

  } catch (error) {
    console.error("Firestore test failed:", error.message);

    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Start server
app.listen(PORT, () => {
  console.log("DASH FREELANCER Backend running on " + PORT);
});
