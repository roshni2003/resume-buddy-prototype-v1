import { useEffect, useState } from "react";
import {
	clearAuthToken,
	createPrototypeToken,
	getAuthToken,
	getStoredUserProfile,
	isValidToken,
	persistAuthToken,
	safeDecodeJwtPayload,
	setStoredUserProfile,
} from "@/utils/auth-token";
import { mixpanelService } from "@/utils/mixpanel";

export interface User {
	id: string;
	email: string;
	name?: string;
	image?: string;
	role?: string;
	rolesList?: string[];
}

export const useAuth = () => {
	const [user, setUser] = useState<User | null>(null);
	const [token, setToken] = useState<string | null>(null);
	const [isLoading, setIsLoading] = useState(true);

	useEffect(() => {
		const loadAuth = () => {
			const storedToken = getAuthToken();
			setToken(storedToken);

			if (storedToken && isValidToken(storedToken)) {
				const profile = getStoredUserProfile();
				const payload = safeDecodeJwtPayload(storedToken) as any;

				if (payload || profile) {
					const userId = payload?.sub || "prototype_user";
					const userEmail = profile?.email || payload?.email || "user@example.com";
					const userName = profile?.name || payload?.name || profile?.email?.split("@")[0] || "User";
					setUser({
						id: userId,
						email: userEmail,
						name: userName,
						role: payload?.role || "user",
						rolesList: payload?.rolesList,
					});
					mixpanelService.identify(userId, {
						email: userEmail,
						user_metadata: { full_name: userName },
					});
					setIsLoading(false);
					return;
				}
			}

			setUser(null);
			setIsLoading(false);
		};

		loadAuth();

		// Listen for storage changes
		window.addEventListener("storage", loadAuth);
		window.addEventListener("auth_changed", loadAuth);
		return () => {
			window.removeEventListener("storage", loadAuth);
			window.removeEventListener("auth_changed", loadAuth);
		};
	}, []);

	const loginPrototype = async (email: string, name?: string) => {
		const newToken = createPrototypeToken(email, name);
		await persistAuthToken(newToken);
		setStoredUserProfile({ email: email.trim().toLowerCase(), name: name?.trim() });
		setToken(newToken);
		setUser({
			id: `user_${Date.now()}`,
			email: email.trim().toLowerCase(),
			name: name?.trim() || email.split("@")[0],
			role: "user",
		});
		window.dispatchEvent(new Event("storage"));
		window.dispatchEvent(new Event("auth_changed"));
	};

	const logout = () => {
		clearAuthToken();
		// Also clean up session drafts from local storage on logout
		try {
			localStorage.removeItem("resume_buddy_guided_story_draft");
			localStorage.removeItem("resume_buddy_outline_entries");
			localStorage.removeItem("resume_buddy_story_interview_session");
			localStorage.removeItem("resume_buddy_last_worked");
			localStorage.removeItem("resume_buddy_manual_draft");
			localStorage.removeItem("resume_buddy_checklist");
		} catch {}
		setUser(null);
		setToken(null);
		window.dispatchEvent(new Event("storage"));
		window.dispatchEvent(new Event("auth_changed"));
		if (typeof window !== "undefined") {
			window.location.href = "/dashboard/resumes";
		}
	};

	return {
		user,
		token,
		isLoading,
		isAuthenticated: Boolean(user && token),
		logout,
		loginPrototype,
	};
};
