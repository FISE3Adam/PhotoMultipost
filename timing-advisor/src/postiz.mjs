// Lien avec Postiz : les comptes connectés (base, lecture seule) et le
// renouvellement d'un jeton expiré, toujours fait par Postiz lui-même. Un jeton
// renouvelé ici rendrait inutilisable celui que Postiz garde.
import pg from 'pg';

export const openPostiz = ({ postizUrl }) => {
  // adresse et identifiants : variables PGHOST, PGUSER… (compose/timing.yaml)
  const pool = new pg.Pool({
    max: 2,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
  });
  // une connexion inactive coupée ne doit pas arrêter le service
  pool.on('error', () => {});

  // seulement les colonnes ouvertes au rôle « timing_reader » (sql/reader-role.sql)
  const load = async (id = null) => {
    const { rows } = await pool.query(
      `SELECT id, name, "customName", "providerIdentifier", "internalId", "organizationId",
              token, "tokenExpiration", disabled, "refreshNeeded", scopes
       FROM "Integration"
       WHERE "deletedAt" IS NULL AND "inBetweenSteps" = false AND type = 'social'
         AND ($1::text IS NULL OR id = $1)
       ORDER BY id`,
      [id]
    );
    return rows.map((p) => {
      let scopes = null;
      try {
        scopes = JSON.parse(p.scopes || 'null');
      } catch {
        // enregistrées dans un format inconnu : non vérifiées
      }
      return {
        id: p.id,
        name: p.customName || p.name,
        network: p.providerIdentifier,
        accountId: p.internalId,
        organizationId: p.organizationId,
        // « jeton de page ___ jeton utilisateur » pour Meta
        token: p.token.split('___')[0],
        // colonne sans fuseau, écrite en UTC : le conteneur tourne avec TZ=UTC
        expired: !!p.tokenExpiration && p.tokenExpiration.getTime() < Date.now(),
        disabled: p.disabled,
        refreshNeeded: p.refreshNeeded,
        scopes: Array.isArray(scopes) && scopes.length ? scopes : null,
      };
    });
  };

  return {
    channels: () => load(),
    // Ouvrir les statistiques d'un compte fait renouveler son jeton par Postiz.
    renew: async ({ id, organizationId }) => {
      const { rows } = await pool.query(
        'SELECT "apiKey" FROM "Organization" WHERE id = $1 AND "deletedAt" IS NULL',
        [organizationId]
      );
      if (!rows[0]?.apiKey || !postizUrl) {
        return null;
      }
      await fetch(`${postizUrl}/public/v1/analytics/${id}?date=7`, {
        headers: { Authorization: rows[0].apiKey },
        signal: AbortSignal.timeout(60_000),
      }).then((p) => p.arrayBuffer());
      return (await load(id))[0] || null;
    },
    close: () => pool.end(),
  };
};
