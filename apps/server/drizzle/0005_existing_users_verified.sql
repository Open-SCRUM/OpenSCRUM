-- Accounts made before OpenSCRUM could send email had no way to verify their
-- address. Treat them as verified, so switching email on does not lock them out.
UPDATE "users" SET "email_verified" = true WHERE "email_verified" = false;
