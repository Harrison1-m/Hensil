# Hensil Studio - B2 Cloud Migration & VPS SSL/Nginx Troubleshooting Report

**Date:** December 8, 2026  
**Project:** Hensil Creative Photography & Media Production Studio  
**Target Host:** Hostpinacle VPS (`178.162.254.195`)  

---

## 1. Executive Summary
This document records the comprehensive technical investigation, debugging steps, and resolutions carried out during the Backblaze B2 cloud storage migration and subsequent VPS production troubleshooting session for Hensil Studio.

---

## 2. Issues Encountered & Root Cause Analysis

### Issue A: Database Permission Denied (`42501`) on Media Assets & Transactions
- **Symptom:** Backend logs reported `permission denied for table media_assets` and `permission denied for table transactions` when clients attempted to load media or administrators attempted uploads.
- **Root Cause:** During pre-migration database backup and inspection (`pg_dump`), table ownership for `media_assets` and `transactions` had defaulted to the `postgres` superuser, while the Express backend connects as `hensil_user`.
- **Resolution:** Updated table ownership and granted full privileges:
  ```sql
  ALTER TABLE public.media_assets OWNER TO hensil_user;
  ALTER TABLE public.transactions OWNER TO hensil_user;
  GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO hensil_user;
  GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO hensil_user;
  ```

### Issue B: 502 Bad Gateway / Connection Refused on API Endpoints
- **Symptom:** `https://178.162.254.195/api/health` returned `502 Bad Gateway`. Nginx error logs showed proxying attempts to port `3001` instead of port `5000`.
- **Root Cause:** A conflicting Nginx server configuration (`digital-forensics-academy`) was configured with `server_name 178.162.254.195;` and intercepted IP-based requests, proxying `/api/` to port `3001` instead of allowing Hensil's default server block (`server_name _;`) to route `/api` to port `5000`.
- **Resolution:** Disabled the conflicting Nginx site symlink and reloaded Nginx:
  ```bash
  sudo rm -f /etc/nginx/sites-enabled/digital-forensics-academy
  sudo systemctl reload nginx
  ```

### Issue C: Frontend Fetch Failure from GitHub Pages
- **Symptom:** The public frontend hosted on GitHub Pages (`https://harrison1-m.github.io/Hensil/`) failed to fetch data from the VPS backend (`https://178.162.254.195/api`).
- **Root Cause:** The Let's Encrypt SSL certificate for the raw IP address `178.162.254.195` had expired (`2026-11-29`), causing modern browsers to silently block cross-origin `fetch()` requests due to invalid/expired security certificates.
- **Resolution:** Force-renewed the SSL certificate via Certbot and reloaded Nginx:
  ```bash
  sudo certbot renew --force-renewal
  sudo systemctl reload nginx
  ```

---

## 3. Storage Architecture & Verification
- **Backblaze B2 S3-Compatible Storage:** Configured via `@aws-sdk/client-s3` and `multer-s3` in `backend/src/routes/media.js`.
- **Pre-Migration Backups:** Secured PostgreSQL backup (`hensil_db_backup.sql`) and local storage archive (`hensil_storage_backup.tar.gz`).
- **Automated Tests:** All 11 backend test suites (`npm test`) execute and pass successfully.
