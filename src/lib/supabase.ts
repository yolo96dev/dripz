import { createClient } from "@supabase/supabase-js";

// Legacy unused Supabase client; authenticated services use the single chat client.
export const supabase: ReturnType<typeof createClient> | null = null as ReturnType<typeof createClient> | null;
