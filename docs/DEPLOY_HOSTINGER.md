# Deploying Krishna Food Products ERP on Hostinger

You need a **Hostinger VPS** (KVM 1 or KVM 2 is enough). Shared / Web / Cloud-startup hosting **cannot** run this app (no Docker, no PostgreSQL service, no long-running Node).

## 1. Get the server
1. hPanel → VPS → buy **KVM 2** (2 vCPU / 8 GB recommended; KVM 1 works for a start).
2. When asked for the operating system choose **Ubuntu 24.04 with Docker**.
3. Set the root password (keep it private). Note the server **IPv4 address**.

## 2. Point the domain at it (DNS)
hPanel → Domains → your domain → DNS / Nameservers → add two **A records**:

| Type | Name | Points to |
|------|------|-----------|
| A | `erp` | server IP |
| A | `api` | server IP |

(Remove any existing `erp` / `api` records first. If the domain uses Hostinger nameservers this is all; otherwise add them at wherever DNS is managed.) Wait 5–30 minutes. Result: app at `https://erp.yourdomain`, API at `https://api.yourdomain`. Two names are required because the login cookie is strict.

## 3. Upload the project
Copy `krishna-erp-deploy.zip` to the server, from your Windows PC:
```
scp krishna-erp-deploy.zip root@SERVER_IP:/root/
```
(or WinSCP / FileZilla, SFTP, port 22). Then open the VPS **Browser terminal** in hPanel (or `ssh root@SERVER_IP`) and run:
```
apt-get install -y unzip
mkdir -p /opt/erp && unzip -o /root/krishna-erp-deploy.zip -d /opt/erp
cd /opt/erp && bash deploy/install.sh
```
It asks for your domain and the admin phone, makes random secrets, builds, starts HTTPS (automatic certificates), loads the 210 shops, staff, the business details and the 20 employees' salaries, and schedules the nightly backup. First build takes ~5–10 minutes.

## 4. First login
* Staff one-time passwords are in `/opt/erp-secrets/staff-passwords.txt` (`cat` it, give each person theirs, then `rm` it). Each person should change the password after first login.
* Sign in at `https://erp.yourdomain` with the admin phone.
* Then: add products & prices (Items), vehicles, the daily workers' wage, Saranya's real phone (Staff), shop phones/balances via **Import**.

## 5. Everyday operations
| Task | Command (in `/opt/erp`) |
|------|-----|
| Status | `docker compose ps` |
| Logs | `docker compose logs -f api` |
| Restart | `docker compose restart` |
| Update after new zip | unzip over it, then `docker compose up -d --build` (migrations run automatically) |
| Backup now | `./deploy/backup.sh` (nightly at 2 AM is already scheduled; files in `/opt/erp-backups`) |

**Copy `/opt/erp-backups` off the server regularly** (and enable Hostinger's weekly VPS snapshots in hPanel). Printing: A4/PDF uses the browser's print; thermal prints from the invoice page (RawBT on Android).

## Troubleshooting
* **Site not opening / certificate error** — DNS not yet pointing at the server (`installer` prints a WARN); wait and run `docker compose restart caddy`. Ports 80 and 443 must be open (also in hPanel → VPS → Firewall).
* **Login "network error"** — `PUBLIC_API_URL` in `.env` must be the `api.` address; after changing `.env` run `docker compose up -d --build`.
* Never run installer steps on a different `.env` against an existing database.
