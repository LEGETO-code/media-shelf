// Cloud sync settings (Supabase, free plan).
// Fill these in once, and every device that opens the app is ready to sign in.
// They can also be entered inside the app under Settings → Cloud sync.
// The "anon" key is designed to be public; your data is protected by your login.
export const DEFAULT_CONFIG = {
  url: 'https://udsygusciduxzrynezib.supabase.co',
  anonKey: 'sb_publishable_Sk2GG_3MJCRtaEYof_iQ5w_1O1r62wZ', // publishable key: safe to be public. NEVER put the secret key here.
};
