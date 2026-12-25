import { getBearerToken, verifySessionToken } from "../lib/auth.session.js";

export const protectRoute = async (req, res, next) => {
  try {
    const cookieToken = req.cookies?.jwt;
    const bearerToken = getBearerToken(req);

    if (cookieToken && bearerToken && cookieToken !== bearerToken) {
      return res.status(401).json({ message: "Unauthorized - Conflicting session" });
    }

    const token = bearerToken || cookieToken;
    const user = await verifySessionToken(token);
    if (!user) {
      return res.status(401).json({ message: "Unauthorized - Invalid or expired session" });
    }

    req.user = user;
    next();
  } catch (error) {
    console.log("Error in protectRoute middleware:", error.message);
    return res.status(500).json({ message: "Error occurred while protecting route" });
  }
};
