// Konfigurasi MONITORING TJ-1060B.
// Memakai project Supabase yang sama dengan aplikasi Folder Glue dan
// publishable key yang sama. Kunci publik ini aman di aplikasi web
// hanya karena database dilindungi Row Level Security (RLS): akun
// pending tidak bisa membaca data TJ-1060B apa pun.
// Jangan pernah mengisi kunci rahasia server di file ini.
window.APP_CONFIG = {
  SUPABASE_URL: "https://hmpoahsqbrdnkcjpaijn.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_GiQWhHjjUkAG5Po_2Q3UQQ_Kzwozvlv"
};
