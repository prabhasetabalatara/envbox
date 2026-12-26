# envbox

    npx envbox setup https://catatanmu.web.id
    npx envbox push proyek-a -m "pesan"
    npx envbox pull proyek-a@2
    npx envbox run proyek-a -- npm run dev
    npx envbox list | log proyek-a | example

## Kontrak API server

Basis `/api/envbox/projects`, header `Authorization: Bearer <token>` (hex 64 karakter).
Nama proyek di URL ter-encode (`a%2Fprod`).

| Request | Balasan |
|---|---|
| GET `/` | `[{name, version, updatedAt}]` |
| GET `/:name` | `[{version, message, createdAt}]` |
| GET `/:name/:versi` atau `/latest` | `{version, blob}` |
| POST `/:name` body `{message, blob}` | `{version}` |

Server wajib: menyimpan hash token saja, membatasi percobaan gagal, menaikkan
nomor versi sendiri, tidak menimpa versi lama, membalas 401/404 sesuai kasus.

Pesan commit disimpan **tanpa enkripsi**, jadi jangan tulis rahasia di sana.
Pakai password panjang: token diturunkan dengan salt tetap.
