# Hướng dẫn làm việc Quizzz ở công ty

## Bước 1 — Chuẩn bị (làm 1 lần ở nhà trước khi đi)

### 1.1 Push code lên GitHub
```bash
# Trong thư mục F:\2Project\Claude AI\Quizzz
git init
git add .
git commit -m "initial commit"
git remote add origin https://github.com/TEN_BAN/quizzz.git
git push -u origin main
```

> ⚠️ Đảm bảo `.gitignore` có dòng `src/shared/firebase.ts` — file này chứa API key, KHÔNG được push.

### 1.2 Lưu firebase.ts riêng
Copy nội dung file `src/shared/firebase.ts` vào một nơi an toàn (email cá nhân, Google Keep, USB...).
Vì file này không được commit, phải tự mang theo.

---

## Bước 2 — Ở công ty (mỗi ngày)

### 2.1 Lấy code về
```bash
git clone https://github.com/TEN_BAN/quizzz.git
cd quizzz
npm install
```

Hoặc nếu đã clone rồi:
```bash
git pull
npm install
```

### 2.2 Khôi phục firebase.ts
Tạo lại file `src/shared/firebase.ts` với nội dung đã lưu ở bước 1.2.

### 2.3 Build và load extension
```bash
npm run build
```
Vào `edge://extensions` → Load unpacked → chọn folder `dist/`

---

## Bước 3 — Mở Claude Code và làm việc

### Cách mở Claude với ít token nhất

Khi bắt đầu chat với Claude, chỉ cần gõ đúng câu này:

```
Đọc CLAUDE.md và cho tôi biết trạng thái project. Đừng đọc file nào khác cho đến khi tôi yêu cầu.
```

Claude sẽ đọc CLAUDE.md (1 file duy nhất) và biết ngay toàn bộ context — không cần đọc lại cả project.

### Khi cần làm feature cụ thể, nói rõ file liên quan:
```
Tôi muốn sửa highlight từ trên web. File liên quan: src/content/index.ts và src/content/highlight.ts
```
→ Claude chỉ đọc đúng file đó, không đọc lung tung.

### Cuối session, yêu cầu cập nhật CLAUDE.md:
```
Cập nhật trạng thái trong CLAUDE.md theo những gì vừa làm.
```

---

## Tóm tắt trạng thái project (2026-04-05)

### Đã xong
- Firebase Auth (Google login, hoạt động trên Edge)
- Firestore sync từ vựng
- Tải từ điển 99k từ từ Firebase Storage
- Options page: Thư viện, Đồng bộ, Cài đặt
- Bulk import từ vựng (CSV/JSON, tự enrich JLPT)

### Cần test / làm tiếp
- Highlight từ trên web + tooltip
- Quiz popup
- Toolbar popup
- Settings panel save/load

---

## Nếu không cài được editor ở công ty

Dùng **GitHub Codespaces** (VS Code trên trình duyệt, miễn phí 60h/tháng):
1. Vào github.com → repo Quizzz
2. Click nút **Code** → tab **Codespaces** → **New codespace**
3. VS Code mở trong browser, có terminal, dùng bình thường
4. Khôi phục `firebase.ts` trong terminal của Codespaces
