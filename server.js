
import express from "express";
import cors from "cors";
import admin from "firebase-admin";

const app = express();
const PORT = process.env.PORT || 3000;

const ADMIN_UID = "AeoMzbPn4LX6VNgaJ9AzFnZJN9W2";

app.use(cors());
app.use(express.json({ limit: "1mb" }));

// Firebase Admin SDK initialization
const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

if (serviceAccount) {
  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(serviceAccount))
  });
}

app.get("/", (req, res) => {
  res.json({
    project: "DASH FREELANCER 2.0",
    status: "Backend is running"
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "OK" });
});

// Verify Firebase login and Admin UID
async function verifyAdmin(req, res, next) {
  try {
    if (!admin.apps.length) {
      return res.status(503).json({
        error: "Firebase backend is not configured"
      });
    }

    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ")
      ? header.slice(7)
      : "";

    if (!token) {
      return res.status(401).json({ error: "Login required" });
    }

    const decoded = await admin.auth().verifyIdToken(token);

    if (decoded.uid !== ADMIN_UID) {
      return res.status(403).json({ error: "Admin access denied" });
    }

    req.admin = decoded;
    next();
  } catch (error) {
    return res.status(401).json({
      error: "Invalid login token"
    });
  }
}

// Admin connection test
app.get("/admin/check", verifyAdmin, (req, res) => {
  res.json({
    success: true,
    message: "Admin verified successfully"
  });
});

app.listen(PORT, () => {
  console.log(`DASH FREELANCER Backend running on ${PORT}`);
});
