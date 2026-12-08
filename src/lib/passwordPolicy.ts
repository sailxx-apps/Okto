export const MIN_PASSWORD_LENGTH = 15;

// A portable keyboard layout for passwords created inside Okto.
export function newPasswordIssue(password: string): 'length' | 'keyboard' | null {
  if (/[^ -~]/.test(password)) return 'keyboard';
  if (password.length < MIN_PASSWORD_LENGTH || !password.trim()) return 'length';
  return null;
}
