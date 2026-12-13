# API Specification

Version: 1.0
Module: Gateway + Identity Service
Phase: 1 (MVP)
Status: Draft

## Purpose

Dokumen ini mendefinisikan spesifikasi seluruh REST API yang digunakan pada Gateway + Identity Service untuk Phase 1.

Dokumen ini menjadi acuan implementasi backend, frontend, QA, serta AI Coding Agent agar seluruh endpoint memiliki standar yang konsisten.

---

# Scope

Phase 1 mencakup API untuk:

* Authentication
* User Management
* Tenant Management
* Branch Management
* Session Management

---

# API Standards

Seluruh endpoint menggunakan:

* RESTful API
* JSON Request & Response
* HTTPS
* Cookie-Based Authentication
* UTF-8 Encoding

Response harus memiliki struktur yang konsisten.

---

# Authentication API

Endpoint:

* POST /auth/login
* POST /auth/logout
* GET /auth/me
* GET /auth/branches
* PUT /auth/active-branch
* GET /auth/session
* DELETE /auth/session/{sessionId}

Setiap endpoint mendefinisikan:

* Purpose
* Request
* Response
* Validation
* Error Response
* Authentication Requirement

---

# User API

Endpoint:

* GET /users
* GET /users/{id}
* POST /users
* PUT /users/{id}
* PATCH /users/{id}/status

Fungsi:

* Create User
* Update User
* View User
* Activate User
* Deactivate User

---

# Role, Akses User & Menu API (Dynamic RBAC)

Sumber aturan: `dokumentasi/portal/dynamic-rbac-spec-gateway.md`. API assignment per cabang (T-22) sudah diganti:
`GET/POST /users/:id/roles` dan `DELETE /users/:id/roles/:assignmentId` **dihapus**, sehingga route-nya 404.
Semua response memakai envelope standar. Setiap perubahan ditulis ke `tenant_audit_log` dalam transaksi yang sama.

**Role tenant.** Role ber-scope `TENANT` dimiliki satu tenant. Aktor platform wajib mengirim `?tenantId=`.

| Endpoint | Permission | Request | Catatan |
| -------- | ---------- | ------- | ------- |
| `GET /roles` | `identity.role.read` | – | role tenant beserta `holderCount` |
| `GET /roles/:id` | `identity.role.read` | – | role + permission; role tenant lain → 404 |
| `POST /roles` | `identity.role.create` | `{ name, description?, permissionIds[] }` | kode diturunkan dari nama; nama dobel → 409 |
| `PUT /roles/:id` | `identity.role.update` | sama dengan POST | role yang dipegang aktor sendiri → 403 |
| `PATCH /roles/:id/status` | `identity.role.update` | `{ status }` | |
| `DELETE /roles/:id` | `identity.role.delete` | – | masih dipegang user aktif → 409 (soft delete) |
| `GET /permissions` | `identity.role.read` | – | pohon menu → permission aktif yang boleh diberikan (tanpa permission platform) |

**Akses user.** Setiap user punya satu membership tenant, satu role, dan cakupan cabang permanen.

| Endpoint | Permission | Request |
| -------- | ---------- | ------- |
| `POST /users` | `identity.user.create` + `identity.user_role.assign` | `{ email, password, name, tenantId?, roleId, branchAccessType, branchIds[] }` |
| `GET /users/:id/access` | `identity.user_role.read` | – → `{ role, branchAccessType, branches, status }` |
| `PUT /users/:id/access` | `identity.user_role.assign` | `{ roleId, branchAccessType, branchIds[] }` |
| `PATCH /users/:id/membership-status` | `identity.user.update` | `{ status: "active" \| "inactive" }` |

Nilai `branchAccessType`:
* `SINGLE_BRANCH`: tepat 1 cabang.
* `MULTIPLE_BRANCH`: 2 cabang atau lebih.
* `ALL_BRANCHES`: 0 cabang dikirim; user otomatis mendapat semua cabang aktif tenant.

Jumlah cabang yang tidak sesuai tipe → 422. Cabang milik tenant lain → 404.

Aturan bersama (kode error ada di field `error` envelope):

* **BR-RL-06 anti-lockout:** setelah perubahan harus tersisa ≥ 1 user aktif yang memegang `identity.role.update`
  **dan** `identity.user_role.assign`. Bila tidak → 409 dan transaksi di-rollback (dikunci per tenant).
* **BR-RL-07:** mengubah akses diri sendiri atau role yang dipegang sendiri → 403.
* **BR-RL-08 anti-eskalasi:** aktor hanya boleh memberi role yang semua permission `identity.*`-nya ia pegang.
  Aktor juga hanya boleh mengelola user yang role-nya tidak lebih kuat. Pelanggaran → 403. Akun platform dikecualikan.
* **BR-BR-05:** aktor `SINGLE`/`MULTIPLE` hanya boleh memberi cabangnya sendiri dan tidak boleh memberi `ALL` → 403.
* `permissionIds` yang berisi permission nonaktif, tidak dikenal, atau khusus platform → 422.

**Cabang aktif session:** `GET /auth/branches` dan `PUT /auth/active-branch` (lihat `frontend-auth-guide.md` §5).

**Audit log:** `GET /audit-logs` (`identity.audit_log.read`, paginasi). Aktor non-platform hanya melihat tenant sendiri.
Nilai `entityType` / `action` yang ditulis (dipakai untuk filter FE):
* `ROLE`: `ROLE_CREATED`, `ROLE_UPDATED`, `ROLE_STATUS_CHANGED`, `ROLE_DELETED`
* `USER_ACCESS`: `USER_CREATED`, `USER_ACCESS_CHANGED`, `MEMBERSHIP_STATUS_CHANGED`
* `SESSION`: `ACTIVE_BRANCH_SWITCHED`
* `MENU` / `PERMISSION` / `ROLE_TEMPLATE` (CISO, `tenant_id` kosong): `*_CREATED`, `*_UPDATED`, `*_ACTIVATED`/`*_DEACTIVATED`, `MENU_DELETED`, `TEMPLATE_STATUS_CHANGED`

Mengubah, menonaktifkan, atau menghapus role juga mensyaratkan aktor memegang semua permission `identity.*` yang sudah ada di role itu (BR-RL-08). Nama template role wajib unik (case-insensitive) → 409.

**Platform (CISO, hanya role platform):**

| Endpoint | Permission |
| -------- | ---------- |
| `GET/POST /platform/menus`, `PUT /platform/menus/:id`, `PATCH /platform/menus/:id/status`, `DELETE /platform/menus/:id` | `identity.platform_menu.read` (GET) / `identity.platform_menu.manage` |
| `POST /platform/permissions`, `PUT /platform/permissions/:id`, `PATCH /platform/permissions/:id/status` | `identity.platform_menu.manage` |
| `GET/POST /platform/role-templates`, `PUT /platform/role-templates/:id`, `PATCH /platform/role-templates/:id/status` | `identity.role_template.manage` |

Aturan menu platform:
* Pohon menu maksimal 3 level.
* Menu yang punya route adalah halaman dan memegang permission. Menu tanpa route adalah grup dan memegang sub-menu.
  Pelanggaran → 422.
* Kode menu yang dobel → 409.
* Menghapus menu yang masih punya sub-menu atau permission → 409.
* Tenant baru otomatis mendapat salinan semua template role yang aktif.

---

# Tenant API

Endpoint:

* GET /tenants
* GET /tenants/{id}
* POST /tenants
* PUT /tenants/{id}

Fungsi:

* Create Tenant
* Update Tenant
* View Tenant

---

# Branch API

Endpoint:

* GET /branches
* GET /branches/{id}
* POST /branches
* PUT /branches/{id}

Fungsi:

* Create Branch
* Update Branch
* View Branch

---

# Session API

Endpoint:

* GET /sessions
* DELETE /sessions/{id}

Fungsi:

* List Active Sessions
* Logout Selected Session

---

# Request Standard

Seluruh request harus:

* Menggunakan Content-Type: application/json
* Menggunakan Cookie Authentication
* Mengikuti DTO Validation
* Menggunakan UUID sebagai identifier

---

# Response Standard

Seluruh response mengikuti format yang konsisten.

Response terdiri dari:

* status
* message
* data
* metadata (optional)

---

# Error Response

Seluruh error mengikuti format yang konsisten.

Kategori error:

* Validation Error
* Authentication Error
* Authorization Error
* Business Error
* Internal Server Error

---

# Validation Rules

Seluruh endpoint harus melakukan validasi terhadap:

* Required Field
* Data Type
* UUID Format
* String Length
* Enum
* Business Validation

---

# Authentication Rules

Endpoint dibagi menjadi dua kategori.

Public Endpoint

* Login
* Password Reset (Future)
* Email Verification (Future)

Protected Endpoint

* Seluruh endpoint selain Public Endpoint.

---

# Authorization Rules

Phase 1 belum menggunakan RBAC. **Diperbarui (Phase 2, G1):** endpoint milik Gateway kini dijaga
permission `identity.*` (default-deny) dan dibatasi scope tenant. Sumber aturan:
`dokumentasi/billing/prasyarat-kasir-spec.md` §5.7 (BR-D1C-01..06), §7.5.2, §8.3.

Validasi dasar (semua endpoint terproteksi):

* User telah login
* User aktif

Guard permission (`PermissionGuard`, dijalankan setelah `SessionGuard`):

* Setiap handler wajib `@RequirePermission('identity.*')`. Tanpa deklarasi → 403.
* Pengecualian: `@Public()` (login, `/health`), `/auth/*` milik diri sendiri
  (`me`, `session`, `logout`), `/sessions` milik diri sendiri, dan proxy downstream
  (permission ditegakkan di service tujuan, BR-D1B-09).
* Permission dihitung ulang dari resolver konteks aktif (`ActiveContextService`) di setiap request.
* Tanpa permission → **403** `{ success:false, message:"Anda tidak memiliki izin untuk aksi ini", error:"ForbiddenException", ... }`.

Pemetaan endpoint → permission:

| Endpoint | Permission |
| -------- | ---------- |
| `GET /tenants`, `GET /tenants/:id` | `identity.tenant.read` |
| `POST /tenants`, `PUT /tenants/:id` | `identity.tenant.create` / `identity.tenant.update` (hanya role platform, BR-D1C-04) |
| `GET /branches`, `GET /branches/:id` | `identity.branch.read` |
| `POST /branches`, `PUT /branches/:id` | `identity.branch.create` / `identity.branch.update` |
| `GET /users`, `GET /users/:id` | `identity.user.read` |
| `POST /users` | `identity.user.create` |
| `PUT /users/:id`, `PATCH /users/:id/status` | `identity.user.update` |
| `POST /users/:id/unlock` | `identity.user.unlock` |
| `GET /roles`, `GET /roles/:id`, `GET /permissions` | `identity.role.read` |
| `POST /roles` / `PUT`, `PATCH /roles/:id/status` / `DELETE /roles/:id` | `identity.role.create` / `identity.role.update` / `identity.role.delete` |
| `GET /users/:id/access` / `PUT /users/:id/access` | `identity.user_role.read` / `identity.user_role.assign` |
| `PATCH /users/:id/membership-status` | `identity.user.update` |
| `GET /audit-logs` | `identity.audit_log.read` |
| `/platform/*` | lihat bagian Dynamic RBAC di atas |
| `GET /admin/sessions` / `DELETE /admin/sessions/:id` | `identity.session.read` / `identity.session.revoke` |
| `GET /admin/login-history` | `identity.login_history.read` |

Scope tenant (BR-D1C-02/03/05):

* Aktor tanpa role `PLATFORM` dibatasi ke tenant aktif; `SUPER_ADMIN` tidak dibatasi dan boleh memakai filter `tenantId`
  (`GET /branches`, `GET /admin/login-history`).
* Data di luar scope → **404** (tenant, cabang, user, session). Filter `tenantId` milik tenant lain pada
  `GET /branches` dan `GET /admin/login-history` oleh aktor non-platform diabaikan (hasil tetap tenant aktor).
* `POST /users` dan `POST /branches` dengan `tenantId` tenant lain oleh aktor non-platform → **403**.
* `PATCH /users/:id/status` dengan `inactive` pada diri sendiri → **422** (BR-D1C-06).
* Dynamic RBAC (menggantikan KP-33/KP-22):
  * status dan `unlock` user hanya boleh untuk target yang role-nya tidak lebih kuat (BR-RL-08) → **403**;
  * menonaktifkan pengelola akses terakhir → **409** (BR-RL-06);
  * `POST /branches` oleh aktor `SINGLE`/`MULTIPLE` → **403**;
  * cabang baru otomatis masuk cakupan user `ALL_BRANCHES`.

---

# HTTP Status Code

Standar status code:

* 200 OK
* 201 Created
* 204 No Content
* 400 Bad Request
* 401 Unauthorized
* 403 Forbidden
* 404 Not Found
* 409 Conflict
* 422 Unprocessable Entity
* 500 Internal Server Error

---

# API Versioning

Seluruh endpoint menggunakan prefix:

```text
/api/v1
```

Contoh:

```text
POST /api/v1/auth/login

GET /api/v1/users

POST /api/v1/tenants

GET /api/v1/branches
```

---

# Future Expansion

Phase 2

* Role API
* Permission API
* Menu API
* User Role API

Phase 3

* OAuth API
* MFA API
* API Key API
* Audit API
* Notification API

---

# Conclusion

API Specification menjadi kontrak resmi antara Backend dan Frontend.

Seluruh endpoint harus mengikuti standar yang telah ditetapkan pada dokumen ini sehingga implementasi tetap konsisten, mudah dipelihara, dan siap dikembangkan pada phase berikutnya.
