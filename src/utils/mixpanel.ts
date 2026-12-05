// Mixpanel external tracking disabled so only Zuvy APIs are called.
export const mixpanelService = {
	identify: (_userId: string, _user?: { user_metadata?: { full_name?: string }; email?: string }) => {},
	setProfileProperties: (_properties: object) => {},
	track: (_name: string, _props?: object) => {},
};
