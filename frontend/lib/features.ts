/**
 * Password reset needs a way to deliver the reset link. This build has no mail
 * service: locally the API can hand the token back (EXPOSE_RESET_TOKEN), but on
 * the public site a visitor would be told a link was sent and never receive it.
 * So the "Forgot password?" entry points only appear where the flow can finish.
 * Build-time, like every NEXT_PUBLIC_ value: set it to "true" in .env.local.
 */
export const PASSWORD_RESET_ENABLED = process.env.NEXT_PUBLIC_ENABLE_PASSWORD_RESET === "true";
