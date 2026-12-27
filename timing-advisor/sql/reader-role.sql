-- Rôle de lecture du conseiller d'horaires. Rejoué à chaque démarrage : sans
-- effet s'il existe déjà. PostgreSQL lui refuse toute écriture, les autres
-- tables, et les colonnes non citées (jetons de renouvellement compris).
\set ON_ERROR_STOP on
SELECT 'CREATE ROLE timing_reader' WHERE NOT EXISTS (
  SELECT FROM pg_roles WHERE rolname = 'timing_reader'
) \gexec
ALTER ROLE timing_reader WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION CONNECTION LIMIT 5 PASSWORD :'reader_password';
ALTER ROLE timing_reader SET default_transaction_read_only = on;
GRANT USAGE ON SCHEMA public TO timing_reader;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM timing_reader;
GRANT SELECT (id, name, "customName", "providerIdentifier", "internalId", "organizationId",
  type, token, "tokenExpiration", disabled, "refreshNeeded", "inBetweenSteps", scopes, "deletedAt")
  ON "Integration" TO timing_reader;
-- clé de l'API publique de Postiz : sert à demander le renouvellement d'un jeton
GRANT SELECT (id, "apiKey", "deletedAt") ON "Organization" TO timing_reader;
