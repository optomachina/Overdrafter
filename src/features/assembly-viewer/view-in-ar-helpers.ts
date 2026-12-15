export const CAD_AR_UNAVAILABLE = "AR needs Safari on iPhone or iPad, or Chrome on an Android phone with Google Play Services for AR. A VR headset that supports WebXR can also open this view. The 3D view works on this device.";
export const CAD_AR_SAFARI = "AR may not open inside an installed app on iPhone. Open this page in Safari to view it in AR.";

export type ArDeviceHint = {
  userAgent: string;
  maxTouchPoints?: number;
  standalone?: boolean;
};

export function getArDeviceHint(): ArDeviceHint {
  return {
    userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
    maxTouchPoints: typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints,
    standalone: (typeof navigator !== "undefined" && (navigator as Navigator & { standalone?: boolean }).standalone === true)
      || (typeof window !== "undefined" && window.matchMedia?.("(display-mode: standalone)").matches === true),
  };
}

export function deviceStatus(input: {
  userAgent?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
} = {}): "ready" | "unsupported" | "safari" {
  if (typeof navigator === "undefined" && input.userAgent === undefined)
    return "unsupported";
  const userAgent = input.userAgent ?? (typeof navigator === "undefined" ? "" : navigator.userAgent);
  const maxTouchPoints = input.maxTouchPoints ?? (typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints);
  const standalone = input.standalone ?? (typeof navigator !== "undefined" && (navigator as Navigator & { standalone?: boolean }).standalone === true);
  const ios = /iPad|iPhone|iPod/i.test(userAgent)
    || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
  if (ios && standalone)
    return "safari";
  if (ios || /Android/i.test(userAgent))
    return "ready";
  return "unsupported";
}

export function fileBaseName(name: string): string {
  const base = name.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "model";
  return base.slice(0, 80);
}
