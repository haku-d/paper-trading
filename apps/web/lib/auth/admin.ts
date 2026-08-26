const DEFAULT_ADMIN_EMAIL = "dcongthanh@gmail.com";

export function getAdminEmail() {
  return (process.env.ADMIN_EMAIL ?? DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
}

export function isAdminEmail(email: string | null | undefined) {
  return email?.trim().toLowerCase() === getAdminEmail();
}
