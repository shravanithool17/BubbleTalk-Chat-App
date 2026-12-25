import jwt from "jsonwebtoken";
import User from "../models/user.model.js";

export async function verifySessionToken(token) {
  if (!token) return null;

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded?.id) return null;

    const user = await User.findById(decoded.id).select("-password");
    return user || null;
  } catch {
    return null;
  }
}

export function getBearerToken(req) {
  const authorization = req.headers?.authorization;
  if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
    return authorization.slice(7).trim();
  }
  return null;
}
