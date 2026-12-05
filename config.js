// Cloud sync settings (Supabase, free plan).
// Fill these in once, and every device that opens the app is ready to sign in.
// They can also be entered inside the app under Settings → Cloud sync.
// The "anon" key is designed to be public; your data is protected by your login.
export const DEFAULT_CONFIG = {
  url: '',      // e.g. 'https://abcdefgh.supabase.co'
  anonKey: '',  // the long "anon public" key from Supabase → Project Settings → API
};
