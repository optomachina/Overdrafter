import { supabase } from "@/integrations/supabase/client";
import type { JobFileRecord } from "../types";

export async function fetchImportedJobFile(id: string): Promise<JobFileRecord | null> {
  const { data, error } = await supabase.from("job_files").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data as JobFileRecord | null;
}

