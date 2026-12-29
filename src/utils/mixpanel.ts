let mixpanelInstance: any = null;
const pendingOps: Array<() => void> = [];

const MIXPANEL_TOKEN =
	(typeof import.meta !== "undefined" && (import.meta.env.VITE_MIXPANEL_TOKEN as string)) ||
	"a4250231f24e572c9a8e8f50217d59ac";

// Initialize Mixpanel only on the client side
if (typeof window !== "undefined" && MIXPANEL_TOKEN) {
	import("mixpanel-browser")
		.then((mp) => {
			mixpanelInstance = mp.default || mp;
			mixpanelInstance.init(MIXPANEL_TOKEN, {
				debug: false,
				track_pageview: true,
				persistence: "localStorage",
				ignore_dnt: true,
				api_host: "https://api-js.mixpanel.com",
			});
			while (pendingOps.length > 0) {
				const op = pendingOps.shift();
				try {
					op?.();
				} catch {
					// ignore
				}
			}
		})
		.catch((err) => {
			console.error("Failed to load mixpanel-browser", err);
		});
}

function runOrQueue(fn: () => void) {
	if (typeof window === "undefined") return;
	if (mixpanelInstance) {
		try {
			fn();
		} catch {
			// ignore
		}
	} else {
		pendingOps.push(fn);
	}
}

export const mixpanelService = {
	identify: (userId: string, user?: { user_metadata?: { full_name?: string }; email?: string }) => {
		if (!userId) return;
		runOrQueue(() => {
			mixpanelInstance.identify(userId);
			const profileProps: Record<string, unknown> = { $user_id: userId };
			if (user?.user_metadata?.full_name) profileProps.$name = user.user_metadata.full_name;
			if (user?.email) profileProps.$email = user.email;
			mixpanelInstance.people.set(profileProps);
		});
	},
	setProfileProperties: (properties: object) => {
		runOrQueue(() => {
			mixpanelInstance.people.set(properties);
		});
	},
	track: (name: string, props?: object) => {
		runOrQueue(() => {
			mixpanelInstance.track(name, props);
		});
	},
};
