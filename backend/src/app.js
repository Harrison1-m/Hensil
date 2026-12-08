require("dotenv").config();

const express = require("express");
const cors = require("cors");

const {
    addAdminClient,
    removeAdminClient
} = require("./notifications");

const adminAuth = require("./middleware/adminAuth");
const contactRoutes = require("./routes/contact");
const bookingsRoutes = require("./routes/bookings");
const invoiceRoutes = require("./routes/invoices");
const mediaRoutes = require("./routes/media");
const paymentRoutes = require("./routes/payments");

const app = express();

// CORS
// The public frontend is hosted on GitHub Pages (https://harrison1-m.github.io/Hensil/)
// and calls this API cross-origin at https://178.162.254.195/api.
const ALLOWED_ORIGINS = [
    "https://harrison1-m.github.io",
    "http://localhost:8001",
    "http://127.0.0.1:8001"
];

app.use(cors({
    origin: (origin, callback) => {
        if (!origin || ALLOWED_ORIGINS.includes(origin) || origin.includes("github.io") || origin.includes("localhost") || origin.includes("127.0.0.1") || origin.includes("178.162.254.195")) {
            callback(null, true);
        } else {
            callback(new Error("Not allowed by CORS"));
        }
    },
    credentials: true
}));

app.use(express.json());

app.use("/api/contact", contactRoutes);
app.use("/api/bookings", bookingsRoutes);
app.use("/api/invoices", invoiceRoutes);
app.use("/api/media", mediaRoutes);
app.use("/api/payment", paymentRoutes);

app.get("/api/health", (req, res) => {
    res.json({
        status: "ok",
        message: "Hensil API is running"
    });
});

// =========================================
// ADMIN LIVE NOTIFICATIONS (SSE)
// =========================================

app.get("/api/admin/events", adminAuth, (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    res.flushHeaders();

    addAdminClient(res);

    req.on("close", () => {
        removeAdminClient(res);
    });
});

module.exports = app;
module.exports.ALLOWED_ORIGINS = ALLOWED_ORIGINS;
