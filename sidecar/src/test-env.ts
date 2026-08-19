// Test-only fail-closed placeholders. Production never loads this module.
process.env.OPENAI_API_KEY ||= "test-openai-key-not-a-credential";
process.env.SIDECAR_INTERNAL_TOKEN ||= "test-sidecar-token-not-a-credential";
process.env.MYSQL_PASSWORD ||= "test-mysql-password-not-a-credential";
