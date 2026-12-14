const crypto = require('crypto');
const User = require('../models/User');

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'agileflow-d885a';
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let certCache = {
  certs: null,
  expiresAt: 0
};

function parseMaxAgeSeconds(cacheControlHeader) {
  if (!cacheControlHeader) return 3600;
  const match = cacheControlHeader.match(/max-age=(\d+)/i);
  if (!match) return 3600;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 3600;
}

async function fetchGoogleCerts(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && certCache.certs && now < certCache.expiresAt) {
    return certCache.certs;
  }

  const response = await fetch(GOOGLE_CERTS_URL);
  if (!response.ok) {
    throw new Error(`Falha ao buscar certificados do Firebase (${response.status})`);
  }

  const certs = await response.json();
  const maxAgeSeconds = parseMaxAgeSeconds(response.headers.get('cache-control'));
  certCache = {
    certs,
    expiresAt: now + maxAgeSeconds * 1000
  };

  return certs;
}

function decodeBase64UrlJson(segment, label) {
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    return JSON.parse(raw);
  } catch {
    throw new Error(`Token inválido: falha ao decodificar ${label}`);
  }
}

async function verifyFirebaseIdToken(token, certsOverride = null) {
  if (!token || typeof token !== 'string') {
    throw new Error('Token ausente ou inválido');
  }

  const segments = token.split('.');
  if (segments.length !== 3) {
    throw new Error('Formato de JWT inválido');
  }

  const [headerB64, payloadB64, signatureB64] = segments;
  if (!headerB64 || !payloadB64 || !signatureB64) {
    throw new Error('Segmentos do JWT inválidos');
  }

  const header = decodeBase64UrlJson(headerB64, 'header');
  const payload = decodeBase64UrlJson(payloadB64, 'payload');

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
    throw new Error('Cabeçalho do token inválido');
  }

  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Audience do token inválida');
  }

  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new Error('Issuer do token inválido');
  }

  if (typeof payload.sub !== 'string' || !payload.sub.trim()) {
    throw new Error('Subject do token inválido');
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) {
    throw new Error('Token expirado');
  }

  if (typeof payload.iat !== 'number' || payload.iat > now + 300) {
    throw new Error('Token emitido no futuro');
  }

  let certs = certsOverride;
  let cert = certs?.[header.kid];

  if (!certsOverride && !cert) {
    certs = await fetchGoogleCerts(false);
    cert = certs?.[header.kid];
    if (!cert) {
      certs = await fetchGoogleCerts(true);
      cert = certs?.[header.kid];
    }
  }

  if (!cert) {
    throw new Error('Chave pública do token não encontrada');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signature = Buffer.from(signatureB64, 'base64url');
  const isValid = verifier.verify(cert, signature);
  if (!isValid) {
    throw new Error('Assinatura do token inválida');
  }

  return payload;
}

function buildManageableSquadRoles(actor) {
  const map = new Map();
  if (!actor || actor.status !== 'approved') {
    return map;
  }

  for (const sq of actor.squads || []) {
    if (sq?.squad && ['po', 'admin'].includes(sq.role)) {
      map.set(sq.squad.toString(), sq.role);
    }
  }

  return map;
}

async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'Token de autenticação ausente ou inválido' });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return res.status(401).json({ message: 'Token de autenticação ausente ou inválido' });
    }

    const payload = await verifyFirebaseIdToken(token);
    const orFilters = [{ firebaseUid: payload.sub }];
    if (payload.email) {
      orFilters.push({ email: payload.email });
    }

    const actor = await User.findOne({ $or: orFilters });
    if (!actor) {
      return res.status(401).json({ message: 'Usuário não encontrado' });
    }

    req.actor = actor;
    req.isGlobalAdmin = actor.globalRole === 'admin';
    req.manageableSquadRoles = buildManageableSquadRoles(actor);

    return next();
  } catch (error) {
    return res.status(401).json({ message: 'Token de autenticação ausente ou inválido', error: error.message });
  }
}

function requireGlobalAdmin(req, res, next) {
  if (!req.isGlobalAdmin) {
    return res.status(403).json({ message: 'Acesso restrito a administradores globais' });
  }
  return next();
}

function requireAdminOrSquadManager(req, res, next) {
  if (!req.isGlobalAdmin && (!req.manageableSquadRoles || req.manageableSquadRoles.size === 0)) {
    return res.status(403).json({ message: 'Sem permissão para acessar a área administrativa' });
  }
  return next();
}

function canManageSquad(req, squadId) {
  if (req.isGlobalAdmin) return true;
  if (!squadId || !req.manageableSquadRoles) return false;
  return req.manageableSquadRoles.has(String(squadId));
}

module.exports = {
  verifyFirebaseIdToken,
  buildManageableSquadRoles,
  requireAuth,
  requireGlobalAdmin,
  requireAdminOrSquadManager,
  canManageSquad
};
