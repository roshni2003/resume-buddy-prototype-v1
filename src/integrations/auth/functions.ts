import { createIsomorphicFn } from "@tanstack/react-start";
import { getAuthToken, getStoredUserProfile, isValidToken, safeDecodeJwtPayload } from "@/utils/auth-token";
import type { AuthSession } from "./types";

/**
 * Derive session locally from the Zuvy JWT token without hitting local /api/auth endpoints.
 */
export const getSession = createIsomorphicFn()
	.client(async (): Promise<AuthSession | null> => {
		try {
			const token = getAuthToken();
			if (!token || !isValidToken(token)) return null;
			const payload = safeDecodeJwtPayload(token) as Record<string, any> | null;
			const profile = getStoredUserProfile();
			const userId = String(payload?.sub || "zuvy_user");
			const email = String(profile?.email || payload?.email || "");
			const name = String(profile?.name || payload?.name || email.split("@")[0] || "User");
			return {
				session: {
					id: userId,
					userId,
					token,
					expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
					createdAt: new Date(),
					updatedAt: new Date(),
				} as AuthSession["session"],
				user: {
					id: userId,
					email,
					name,
					username: email.split("@")[0] || "user",
					displayUsername: name,
					emailVerified: true,
					twoFactorEnabled: false,
					createdAt: new Date(),
					updatedAt: new Date(),
				} as AuthSession["user"],
			};
		} catch {
			return null;
		}
	})
	.server(async (): Promise<AuthSession | null> => null);
