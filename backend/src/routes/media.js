const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const multer = require("multer");
const { S3Client, GetObjectCommand } = require("@aws-sdk/client-s3");
const multerS3 = require("multer-s3");
const pool = require("../db");
const adminAuth = require("../middleware/adminAuth");

const router = express.Router();

const STORAGE_DIR = path.join(__dirname, "../storage/originals");
if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true });
}

// Check if valid B2 S3 credentials are provided (present and not template strings)
const b2KeyId = process.env.B2_KEY_ID || "";
const b2AppKey = process.env.B2_APPLICATION_KEY || "";
const useB2 = b2KeyId && b2AppKey && !b2KeyId.includes("your_") && !b2AppKey.includes("your_");

let s3 = null;
let bucketName = process.env.B2_BUCKET || "hensil-media-production";

if (useB2) {
    s3 = new S3Client({
        region: process.env.B2_REGION || "us-west-004",
        endpoint: process.env.B2_ENDPOINT || "https://s3.us-west-004.backblazeb2.com",
        credentials: {
            accessKeyId: process.env.B2_KEY_ID,
            secretAccessKey: process.env.B2_APPLICATION_KEY
        },
        forcePathStyle: true
    });
}

// Primary storage: B2 if configured, else local disk
const b2Storage = useB2 ? multerS3({
    s3: s3,
    bucket: bucketName,
    key: (req, file, cb) => {
        const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
        cb(null, "originals/" + uniqueSuffix + path.extname(file.originalname));
    }
}) : null;

const diskStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, STORAGE_DIR);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
        cb(null, uniqueSuffix + path.extname(file.originalname));
    }
});

const uploadDisk = multer({ storage: diskStorage, limits: { fileSize: 50 * 1024 * 1024 } });
const uploadB2 = useB2 ? multer({ storage: b2Storage, limits: { fileSize: 50 * 1024 * 1024 } }) : null;

const LICENSE_SECRET = process.env.LICENSE_SECRET || "hensil-secure-license-secret-key";

function generateLicenseToken(mediaId, phone) {
    const data = `${mediaId}:${phone}:${Date.now()}`;
    const sig = crypto.createHmac("sha256", LICENSE_SECRET).update(data).digest("hex");
    return Buffer.from(`${data}:${sig}`).toString("base64");
}

function verifyLicenseToken(token, mediaId) {
    try {
        const decoded = Buffer.from(token, "base64").toString("utf8");
        const [mId, phone, timestamp, sig] = decoded.split(":");
        if (mId !== mediaId) return false;
        const data = `${mId}:${phone}:${timestamp}`;
        const expectedSig = crypto.createHmac("sha256", LICENSE_SECRET).update(data).digest("hex");
        return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig));
    } catch (err) {
        return false;
    }
}

// GET /api/media - Cursor-based infinite scroll (Latest first)
router.get("/", async (req, res) => {
    try {
        const { cursor, category, limit = 12 } = req.query;
        const parsedLimit = parseInt(limit, 10) || 12;

        let query = `
            SELECT id, title, category, type, price, preview_path, is_locked, created_at
            FROM media_assets
            WHERE ($1::timestamp IS NULL OR created_at < $1)
            AND ($2::text IS NULL OR category = $2)
            ORDER BY created_at DESC
            LIMIT $3 + 1
        `;

        const values = [cursor || null, category || null, parsedLimit];
        const result = await pool.query(query, values);

        const rows = result.rows;
        let hasMore = false;
        if (rows.length > parsedLimit) {
            hasMore = true;
            rows.pop(); // Remove extra row
        }

        res.json({
            data: rows,
            nextCursor: rows.length > 0 ? rows[rows.length - 1].created_at : null,
            hasMore
        });
    } catch (err) {
        console.error("Error fetching media:", err);
        res.status(500).json({ error: "Internal server error" });
    }
});

// POST /api/media - Admin upload media with automatic fallback from B2 to local storage on auth failure
router.post("/", adminAuth, (req, res) => {
    const handleUpload = (uploader, isUsingB2) => {
        uploader.single("file")(req, res, async (err) => {
            if (err) {
                console.warn("Upload middleware error (B2/S3 attempt):", err.message);
                if (isUsingB2) {
                    console.warn("B2 upload failed. Falling back to local disk storage...");
                    return handleUpload(uploadDisk, false);
                }
                return res.status(400).json({ error: "Upload failed: " + err.message });
            }

            try {
                if (!req.file) {
                    return res.status(400).json({ error: "No file uploaded" });
                }

                const { title, category = "general", type = "image", price = 0, is_locked = "true" } = req.body;
                const originalPath = isUsingB2 ? req.file.key : req.file.filename;
                const isLockedBool = is_locked === "true" || is_locked === true;

                const query = `
                    INSERT INTO media_assets (title, category, type, price, original_path, preview_path, is_locked)
                    VALUES ($1, $2, $3, $4, $5, $6, $7)
                    RETURNING id, title, category, type, price, original_path, preview_path, is_locked, created_at
                `;

                const values = [
                    title || req.file.originalname,
                    category,
                    type,
                    parseFloat(price) || 0,
                    originalPath,
                    originalPath,
                    isLockedBool
                ];

                const result = await pool.query(query, values);
                return res.status(201).json(result.rows[0]);
            } catch (dbErr) {
                console.error("Error saving media record to database:", dbErr);
                return res.status(500).json({ error: "Internal server error during database save" });
            }
        });
    };

    if (useB2 && uploadB2) {
        handleUpload(uploadB2, true);
    } else {
        handleUpload(uploadDisk, false);
    }
});

// GET /api/media/download/:id - Secure download endpoint
router.get("/download/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { token, phone } = req.query;

        const mediaResult = await pool.query("SELECT * FROM media_assets WHERE id = $1", [id]);
        if (mediaResult.rows.length === 0) {
            return res.status(404).json({ error: "Media asset not found" });
        }

        const asset = mediaResult.rows[0];

        // SEO and headers
        if (asset.is_locked) {
            res.setHeader("X-Robots-Tag", "noindex, nofollow");
            let authorized = false;
            if (token && verifyLicenseToken(token, id)) {
                authorized = true;
            } else if (phone) {
                const txResult = await pool.query(
                    "SELECT * FROM transactions WHERE media_id = $1 AND phone = $2 AND status = 'completed'",
                    [id, phone]
                );
                if (txResult.rows.length > 0) {
                    authorized = true;
                }
            }

            if (!authorized) {
                return res.status(403).json({ error: "Access denied. Payment required or invalid license token." });
            }
        } else {
            res.setHeader("X-Robots-Tag", "index, follow");
        }

        // Check if file exists locally first, or use S3 if configured and not found locally
        const localFilePath = path.join(STORAGE_DIR, asset.original_path);
        if (fs.existsSync(localFilePath)) {
            res.setHeader("Content-Disposition", `attachment; filename="${asset.title}${path.extname(asset.original_path)}"`);
            return fs.createReadStream(localFilePath).pipe(res);
        }

        if (useB2 && s3) {
            try {
                const command = new GetObjectCommand({
                    Bucket: bucketName,
                    Key: asset.original_path
                });

                const s3Response = await s3.send(command);

                res.setHeader("Content-Disposition", `attachment; filename="${asset.title}${path.extname(asset.original_path)}"`);
                if (s3Response.ContentType) {
                    res.setHeader("Content-Type", s3Response.ContentType);
                }

                return s3Response.Body.pipe(res);
            } catch (s3Err) {
                console.warn("S3 download failed, attempting local fallback:", s3Err.message);
            }
        }

        return res.status(404).json({ error: "Media file not found on server or storage backend." });
    } catch (err) {
        console.error("Error downloading media:", err);
        res.status(500).json({ error: "Internal server error" });
    }
});

module.exports = router;
module.exports.generateLicenseToken = generateLicenseToken;
