import { AnonymousHomeLanding } from "./AnonymousHomeLanding";

type QuoteIntelligenceLandingProps = {
  onUpload: () => void;
  onSignIn: () => void;
  onCreateAccount: () => void;
  isUploadDisabled?: boolean;
};

/** Signed-out workspace links keep the upload intent through the existing auth gate. */
export function QuoteIntelligenceLanding({ onCreateAccount, ...props }: QuoteIntelligenceLandingProps) {
  return <AnonymousHomeLanding {...props} onSignUp={onCreateAccount} />;
}
