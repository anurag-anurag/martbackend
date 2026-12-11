import { oid, str, req, model } from './schema.js';

export const Session = model(
  "Session",
  {
    user: oid("User", req),
    expiresAt: { type: Date, ...req },
    sessionId: str({ ...req, unique: true }),
    loginVersion: str(),
    verifiedMobile: str(),
    shoppingName: str(),
    shoppingMobile: str(),
    billDevice: str(),
  },
  [[{ expiresAt: 1 }, { expireAfterSeconds: 0 }], [{ user: 1 }]],
);
