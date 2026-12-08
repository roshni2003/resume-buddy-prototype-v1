import type { ResumeData } from "@/schema/resume/data";
import { getAuthToken } from "@/utils/auth-token";
import { defaultResumeData } from "@/schema/resume/data";
import { isStandaloneMode, localResumeStore } from "@/utils/local-resumes";

const DEFAULT_ZUVY_OPENAPI_BASE = "https://api.resume-builder.zuvy.org/api/openapi";
const VITE_AI_BASE_URL_DEV = (
	(import.meta.env.VITE_AI_BASE_URL_DEV as string) || DEFAULT_ZUVY_OPENAPI_BASE
).replace(/\/$/, "");
const ZUVY_API_ROOT_URL = VITE_AI_BASE_URL_DEV.replace(/\/openapi$/, "");

export const UNAUTHORIZED_EVENT = "app:unauthorized";
export const UNAUTHORIZED_FLAG_KEY = "app:unauthorized:pending";

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
	const url = path.startsWith("http")
		? path
		: `${VITE_AI_BASE_URL_DEV}${path.startsWith("/") ? "" : "/"}${path}`;
	const token = getAuthToken();

	const isGet = !options.method || options.method.toUpperCase() === "GET";
	const response = await fetch(url, {
		...options,
		headers: {
			...(!isGet ? { "Content-Type": "application/json" } : {}),
			...(token ? { Authorization: `Bearer ${token}` } : {}),
			...options.headers,
		},
	});



	if (response.status === 401) {
		const bodyText = await response
			.clone()
			.text()
			.catch(() => "<unreadable>");


		// ONLY show the user-friendly dialog if we actually sent a token that was rejected.
		// If no token was sent (token is null/empty), it's a silent failure that should
		// be handled by the route's redirect logic, not a popup.
		if (typeof window !== "undefined" && token) {
			// Sticky marker so we don't miss the dialog if the event fires before the UI mounts.
			try {
				window.sessionStorage.setItem(UNAUTHORIZED_FLAG_KEY, "1");
			} catch {
				// ignore
			}

			window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: { url, bodyText } }));
		}

		throw new Error("Unauthorized");
	}

	if (!response.ok) {
		const errorBodyText = await response.clone().text().catch(() => "");
		let errorBody: any = {};
		try {
			errorBody = JSON.parse(errorBodyText);
		} catch (e) {
			// ignore
		}

		const err = new Error(errorBody.message || `Request failed with status ${response.status}`) as Error & {
			status?: number;
		};
		err.status = response.status;
		throw err;
	}

	if (response.status === 204) {
		return undefined as unknown as T;
	}

	return response.json();
}

export interface ResumeSummary {
	id: string;
	name: string;
	slug: string;
	tags: string[];
	isPublic: boolean;
	isLocked: boolean;
	hasPassword?: boolean;
	createdAt: Date;
	updatedAt: Date;
	data: ResumeData;
}

export interface ResumeStatistics {
	totalResumes: number;
	totalDownloads: number;
	lastUpdated: string | null;
}

export interface PaginationInfo {
	page: number;
	limit: number;
	totalUsers: number;
	totalPages: number;
}

export interface ResumeAIUsage {
	resumeId: string;
	requestsCount: number;
	tokensUsed: number;
	costUsd: number;
}

export interface AIStats {
	totalCalls: number;
	failedCalls: number;
	failureRatePercent: number;
	totalTokens: number;
	totalCostUsd: number;
	perResumeUsage: ResumeAIUsage[];
}

export interface DownloadStats {
	total: number;
	pdf: number;
	docx: number;
	hasAtLeastOneDownload: boolean;
	downloadsPerUser: number;
}

export interface UserAnalyticsItem {
	userId: string | number;
	name?: string;
	email?: string;
	hasAtLeastOneResume: boolean;
	totalLiveResumes: number;
	lastResumeUpdatedAt: string;
	downloads: DownloadStats;
	ai?: AIStats;
}

export interface UserAnalyticsResponse {
	pagination: PaginationInfo;
	users: UserAnalyticsItem[];
	global?: {
		tokens: {
			totalTokens: number;
			distinctUsers: number;
			totalCostUsd?: number;
		};
		failureRate: {
			totalCalls: number;
			failedCalls: number;
			failureRatePercent: number;
			totalCostUsd?: number;
		};
		daily: any[];
		weekly: any[];
		monthly: any[];
	};
}

// AI Invocation Specifics
export interface AIInvocationItem {
	id: string;
	resumeId: string;
	keyName: string;
	userInput: string;
	response: string;
	status: "success" | "failure" | "timeout" | string;
	errorCode: string | null;
	errorMessage: string | null;
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
	dollarUsed: number;
	model: string;
	latencyMs: number;
	createdAt: string;
}

export interface AIInvocationSummary {
	totalInvocations: number;
	successCount: number;
	errorCount: number;
	timeoutCount: number;
	failedCalls: number;
	failureRatePercent: number;
	totalTokens: number;
	totalCostUsd: number;
	averageLatencyMs: number;
}

export interface AIInvocationsResponse {
	pagination: PaginationInfo & { totalInvocations: number };
	summary: AIInvocationSummary;
	invocations: AIInvocationItem[];
}

// Analytics New APIs
export interface KeyUsageDetail {
	keyName: string;
	totalTokens: number;
	totalDollarUsed?: number;
	dollarUsed?: number;
	totalCalls?: number;
}
export interface KeyUsageResponse {
	startDate: string;
	endDate: string;
	totalTokens?: number;
	totalDollarUsed?: number;
	uniqueUsers?: number;
	details: KeyUsageDetail[];
}

export interface JDMatchesResponse {
	startDate: string;
	endDate: string;
	total: number;
	averageScore: number;
	percentages: {
		strong: number;
		good: number;
		moderate: number;
		need_work: number;
	};
	counts: {
		strong: number;
		good: number;
		moderate: number;
		need_work: number;
	};
}

export interface ResumeClicksMetrics {
	totalClicks: number;
	uniqueUsers: number;
}
export interface ResumeClicksResponse {
	startDate: string;
	endDate: string;
	metrics: {
		"resume-upload": ResumeClicksMetrics;
		"jd-matching": ResumeClicksMetrics;
		"blank-template": ResumeClicksMetrics;
		"resume-review": ResumeClicksMetrics;
	};
}

export interface ErrorCountsResponse {
	startDate: string;
	endDate: string;
	counts: {
		[key: string]: number;
	};
}

export interface AnalyticsSummaryResponse {
	startDate?: string | null;
	endDate?: string | null;
	totalUsers: number;
	activeUsers: number;
	totalResumesCreated: number;
	totalDistinctAiUsers: number;
	downloads: {
		pdf: number;
		docx: number;
		total: number;
		avgResumesPerUser?: number;
		uniqueDownloaders?: number;
		uniqueDownloadersPdf?: number;
		uniqueDownloadersDocx?: number;
	};
}

export interface AIUsageSplitResponse {
	startDate?: string | null;
	endDate?: string | null;
	totalCalls: number;
	successRatePercent: number;
	failRatePercent: number;
	totalTokens: number;
	totalAiSpendUsd: number;
	totalDistinctAiUsers: number;
}



// JD Match
export interface JDMatchResult {
	match_score: number;
	verdict: string;
	matched_keywords: string[];
	missing_keywords: string[];
	missing_skills: string[];
	suggestions: string[];
	summary: string;
}

export interface JDMatchResponse {
	success: boolean;
	jd_match_id?: string;
	jdMatch: JDMatchResult;
}

export type StorySectionType = "experience" | "project" | "education" | "volunteering";

export type StoryInterviewMissingArea =
	| "contribution"
	| "outcome"
	| "technical_contribution"
	| "problem_solved"
	| "result"
	| "coursework_details"
	| "achievement_or_grade"
	| "initiative_details"
	| "reach_or_impact";

export interface ConductStoryInterviewBaseRequest {
	story_id: string;
	topic?: string;
	conversation_history?: Array<{ role: "user" | "assistant"; content: string }>;
	latest_answer: string;
}

export interface ConductExperienceStoryInterviewRequest extends ConductStoryInterviewBaseRequest {
	role_title?: string;
	company_name?: string;
}

export interface ConductProjectStoryInterviewRequest extends ConductStoryInterviewBaseRequest {
	project_name?: string;
	technologies_used?: string;
}

export interface ConductEducationStoryInterviewRequest extends ConductStoryInterviewBaseRequest {
	degree_or_course?: string;
	institution_name?: string;
}

export interface ConductVolunteeringStoryInterviewRequest extends ConductStoryInterviewBaseRequest {
	organization_or_initiative?: string;
}

export interface ConductStoryInterviewResponse {
	story_id: string;
	topic: string;
	role_title?: string | null;
	company_name?: string | null;
	project_name?: string | null;
	technologies_used?: string | null;
	degree_or_course?: string | null;
	institution_name?: string | null;
	organization_or_initiative?: string | null;
	status: "valid" | "invalid_input" | "needs_more_info";
	error_message: string | null;
	missing_area: StoryInterviewMissingArea | null;
	follow_up_question: string | null;
	bullet_drafts: string[];
	ready: boolean;
	conversation_history: Array<{
		sequence: number;
		role: "user" | "assistant";
		content: string;
		status?: "valid" | "invalid_input" | "needs_more_info";
		missingArea?: StoryInterviewMissingArea | null;
		createdAt: string;
	}>;
	usage: {
		input_tokens: number;
		output_tokens: number;
		total_tokens: number;
	};
}

export type ConductExperienceStoryInterviewResponse = ConductStoryInterviewResponse;

export interface StoryInterviewTurnPayload {
	serial_no: number;
	question_asked: string | null;
	user_response: string;
	ai_question: string | null;
	status?: "valid" | "invalid_input" | "needs_more_info";
	missing_area?: StoryInterviewMissingArea | null;
}

export interface StoryInterviewConversationPayload {
	topic: string;
	ready: boolean;
	bullet_drafts?: string[];
	turns: StoryInterviewTurnPayload[];
}

export interface SyncStoryInterviewRequest {
	story_id: string;
	interview_type?: StorySectionType;
	role_title?: string;
	company_name?: string;
	interview_duration?: number;
	input_tokens?: number;
	output_tokens?: number;
	total_tokens?: number;
	conversations: StoryInterviewConversationPayload[];
	bullet_drafts?: string[];
}

export interface SyncStoryInterviewResponse {
	success: boolean;
	story_id: string;
	voice_session_id: string;
	interview_type: StorySectionType;
	key_name: string;
	status: string;
	conversations_count: number;
	token_usage: {
		input_tokens: number;
		output_tokens: number;
		total_tokens: number;
		dollar_used: number;
	};
}

export interface AutoResumeSummaryResponse {
	profile_type: "fresher" | "experienced";
	summary: string;
}

function openApiAiPath(endpoint: string): string {
	const clean = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
	return `${VITE_AI_BASE_URL_DEV}${VITE_AI_BASE_URL_DEV.endsWith("/openapi") ? "" : "/openapi"}/ai${clean}`;
}

function postStoryInterviewTurn<T extends ConductStoryInterviewBaseRequest>(endpoint: string, payload: T) {
	const cleanBody: Record<string, unknown> = {
		story_id: payload.story_id,
		latest_answer: payload.latest_answer,
		conversation_history: payload.conversation_history?.length ? payload.conversation_history : [],
	};
	for (const [k, v] of Object.entries(payload)) {
		if (k === "story_id" || k === "latest_answer" || k === "conversation_history") continue;
		if (typeof v === "string" && v.trim()) {
			cleanBody[k] = v.trim();
		}
	}
	return request<ConductStoryInterviewResponse>(openApiAiPath(endpoint), {
		method: "POST",
		body: JSON.stringify(cleanBody),
	});
}

// ----- Helpers -----

/** Safely parse any date-like value into a valid Date. Handles the backend bug where hour=24 is returned. */
export const safeParseDate = (value: unknown): Date => {
	let parsedDate = new Date("invalid");

	if (value instanceof Date) {
		parsedDate = value;
	} else if (typeof value === "string" && value.length > 0) {
		let str = value;
		// Fix backend bug: hour 24 is invalid ISO — normalize T24:xx:xx to T00:xx:xx
		const h24Match = str.match(/^(\d{4}-\d{2}-\d{2})T24:(.*)$/);
		if (h24Match) {
			str = `${h24Match[1]}T00:${h24Match[2]}`;
		}
		const d = new Date(str);
		if (!isNaN(d.getTime())) {
			parsedDate = d;
		} else {
			// Try numeric string (unix ms)
			const num = Number(str);
			if (!isNaN(num)) {
				const d2 = new Date(num);
				if (!isNaN(d2.getTime())) parsedDate = d2;
			}
		}
	} else if (typeof value === "number") {
		const d = new Date(value);
		if (!isNaN(d.getTime())) parsedDate = d;
	}

	// Fix backend bug: Backend mixes IST Date with UTC Time between midnight and 5:30 AM IST,
	// which creates a timestamp exactly 24 hours in the future.
	if (!isNaN(parsedDate.getTime())) {
		const now = Date.now();
		// If the date is more than 5 minutes in the future, it's definitely the +24hr bug
		if (parsedDate.getTime() > now + 5 * 60 * 1000) {
			parsedDate = new Date(parsedDate.getTime() - 24 * 60 * 60 * 1000);
		}
	}

	return parsedDate;
};

/** Normalize various date formats (e.g., MM/YYYY) into YYYY-MM-DD for HTML date inputs */
export const normalizeDateForInput = (dateStr: string | undefined | null): string => {
	if (!dateStr) return "";

	// Already YYYY-MM-DD
	if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;

	// Try MM/YYYY or MM-YYYY
	const mmYyyyMatch = dateStr.match(/^(\d{1,2})[\/\-](\d{4})$/);
	if (mmYyyyMatch) {
		return `${mmYyyyMatch[2]}-${mmYyyyMatch[1].padStart(2, "0")}-02`; // Use 02 to avoid timezone underflow
	}

	// Try parsing with Date
	const d = new Date(dateStr);
	if (!isNaN(d.getTime())) {
		return d.toISOString().split("T")[0];
	}

	return dateStr;
};

const scrubMockStrings = (obj: any): any => {
	if (Array.isArray(obj)) {
		return obj.map(scrubMockStrings);
	}
	if (obj !== null && typeof obj === "object") {
		const result: any = {};
		let hasDummyString = false;
		for (const key of Object.keys(obj)) {
			if (typeof obj[key] === "string" && obj[key] === "string") {
				hasDummyString = true;
			}
			result[key] = scrubMockStrings(obj[key]);
		}

		// If this object had dummy strings, it's likely a mocked object.
		// Reset its 'hidden' property to false so it doesn't appear dim.
		if (hasDummyString && "hidden" in result) {
			result.hidden = false;
		}

		return result;
	}
	if (typeof obj === "string" && obj === "string") {
		return "";
	}
	return obj;
};

const mapResume = (resume: ResumeSummary): ResumeSummary => {
	const data = scrubMockStrings(resume.data ?? {});
	const sections = data.sections ?? {};
	const experience = sections.experience ?? { items: [] };
	const education = sections.education ?? { items: [] };

	return {
		...resume,
		tags: resume.tags ?? [],
		isPublic: resume.isPublic ?? false,
		isLocked: resume.isLocked ?? false,
		createdAt: safeParseDate(resume.createdAt),
		updatedAt: safeParseDate(resume.updatedAt),
		data: {
			...defaultResumeData,
			...data,
			picture: {
				...defaultResumeData.picture,
				...(data.picture || {}),
			},
			basics: {
				...defaultResumeData.basics,
				...(data.basics || {}),
			},
			summary: {
				...defaultResumeData.summary,
				...(data.summary || {}),
			},
			metadata: {
				...defaultResumeData.metadata,
				...(data.metadata || {}),
				typography: {
					...defaultResumeData.metadata.typography,
					...(data.metadata?.typography || {}),
				},
				page: {
					...defaultResumeData.metadata.page,
					...(data.metadata?.page || {}),
				},
				design: {
					...defaultResumeData.metadata.design,
					...(data.metadata?.design || {}),
				},
			},
			sections: {
				...defaultResumeData.sections,
				...sections,
				education: {
					...education,
					items: (education.items || []).map((item: Record<string, any>) => {
						let description = typeof item.description === "string" ? item.description : "";
						let modeData: any = {};

						const commentMatch = description.match(/<!-- modeData: (.*?) -->/);
						if (commentMatch) {
							try {
								modeData = JSON.parse(decodeURIComponent(commentMatch[1]));
							} catch (e) {
								// ignore
							}
							description = description.replace(commentMatch[0], "").trim();
						}

						// If modeData is empty (e.g. older data), populate it from current real fields based on college mode
						if (Object.keys(modeData).length === 0) {
							if (item.college === "School") {
								modeData.schoolName_school = item.school || "";
								modeData.board_school = item.degree || "";
								modeData.percentage_school = item.grade || "";
							} else {
								modeData.collegeName_college = item.school || "";
								modeData.degree_college = item.degree || "";
								modeData.specialization_college = item.area || "";
								modeData.cgpa_college = item.grade || "";
							}
						}

						return {
							...item,
							...modeData,
							description,
							startDate: normalizeDateForInput(item.startDate),
							endDate: normalizeDateForInput(item.endDate),
							school: item.school === " " ? "" : (item.school || ""),
						};
					}) as any[],
				},
				projects: {
					...(sections.projects ?? { items: [] }),
					items: ((sections.projects?.items as Record<string, any>[]) || []).map((item) => {
						let description = typeof item.description === "string" ? item.description : "";
						let role = typeof item.role === "string" ? item.role : "";

						if (!role && description) {
							const commentMatch = description.match(/<!-- role: (.*?) -->/);
							if (commentMatch) {
								try {
									role = decodeURIComponent(commentMatch[1]);
								} catch (e) {
									role = commentMatch[1];
								}
								description = description.replace(commentMatch[0], "").trim();
							}
						}

						return {
							...item,
							description,
							role,
						};
					}) as any[],
				},
				experience: {
					...experience,
					items: (experience.items || []).map((item: Record<string, any>) => {
						let expData: any = {};
						let description = typeof item.description === "string" ? item.description : "";
						const commentMatch = description.match(/<!-- expData: (.*?) -->/);
						if (commentMatch) {
							try {
								expData = JSON.parse(decodeURIComponent(commentMatch[1]));
								description = description.replace(commentMatch[0], "").trim();
							} catch (e) { }
						}

						return {
							...item,
							description,
							startDate: normalizeDateForInput(expData.startDate || item.startDate || ""),
							endDate: normalizeDateForInput(expData.endDate || item.endDate || ""),
							currentlyWorkingHere: expData.currentlyWorkingHere ?? item.currentlyWorkingHere ?? false,
						};
					}) as any[],
				},
				languages: {
					...(sections.languages || { items: [] }),
					items: ((sections.languages || {}).items || []).map((item: Record<string, any>) => {
						let icon = item.icon || "translate";
						try {
							if (item.fluency) {
								const parsed = JSON.parse(item.fluency);
								if (parsed.icon) {
									icon = parsed.icon;
								}
							}
						} catch (e) { }
						return {
							...item,
							icon,
						};
					}) as any[],
				},
				interests: {
					...(sections.interests || { items: [] }),
					items: ((sections.interests || {}).items || []).map((item: Record<string, any>) => {
						let name = item.name || "";
						let icon = item.icon;
						const match = name.match(/<!-- icon: (.*?) -->/);
						if (match) {
							icon = match[1];
							name = name.replace(match[0], "").trim();
						}
						return {
							...item,
							name,
							icon: icon === "heart" || icon === "football" ? "star" : (icon || "star"),
						};
					}) as any[],
				},
			},
		},
	};
};

// ----- API -----

export const api = {
	// 1. GET: /resumes/user
	fetchResumes: async (options: { tags?: string[]; sort?: string } = {}) => {
		if (isStandaloneMode() || !VITE_AI_BASE_URL_DEV) {
			return localResumeStore.getAll().map(mapResume);
		}
		try {
			const searchParams = new URLSearchParams();
			if (options.tags?.length) {
				for (const tag of options.tags) {
					searchParams.append("tags", tag);
				}
			}
			if (options.sort) {
				searchParams.append("sort", options.sort);
			}
			const queryString = searchParams.toString();
			const resumes = await request<ResumeSummary[]>(`/resumes/user${queryString ? `?${queryString}` : ""}`);

			return resumes.map(mapResume);
		} catch (error) {
			console.warn("Falling back to local resume store for fetchResumes", error);
			return localResumeStore.getAll().map(mapResume);
		}
	},

	// 2. GET: /resumes/{id}
	fetchResume: async (id: string) => {
		// "active-story-draft" or local non-UUID ids are local drafts and should never hit the remote backend
		const isRemoteId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
		if (isStandaloneMode() || !VITE_AI_BASE_URL_DEV || !isRemoteId || id === "active-story-draft") {
			const local = localResumeStore.getById(id);
			if (local) return mapResume(local);
			if (!isRemoteId) {
				return mapResume(localResumeStore.getById("sample-resume-v1") || {
					id,
					name: "My Resume",
					slug: id,
					tags: [],
					data: defaultResumeData,
					isPublic: false,
					isLocked: false,
					createdAt: new Date(),
					updatedAt: new Date(),
				});
			}
		}
		try {
			const resume = await request<ResumeSummary>(`/resumes/${id}`);
			return mapResume(resume);
		} catch (error) {
			console.warn(`Falling back to local resume store for fetchResume(${id})`, error);
			const local = localResumeStore.getById(id);
			if (local) return mapResume(local);
			throw error;
		}
	},

	// 3. PUT: /resumes/{id}
	updateResume: async (
		id: string,
		data: Partial<Omit<ResumeSummary, "id" | "createdAt" | "updatedAt">>
	): Promise<{ updated: boolean; notFound?: boolean }> => {
		const isRemoteId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
		const existing = localResumeStore.getById(id);
		if (existing) {
			localResumeStore.save({
				...existing,
				...data,
				data: (data.data as ResumeData) || existing.data,
				updatedAt: new Date(),
			});
		}
		if (!VITE_AI_BASE_URL_DEV || !isRemoteId || id === "active-story-draft" || (isStandaloneMode() && !getAuthToken())) {
			return { updated: false };
		}
		try {
			await request<void>(`/resumes/${id}`, {
				method: "PUT",
				body: JSON.stringify(data),
			});
			return { updated: true };
		} catch (error: any) {
			const isNotFound = error?.status === 404 || /\b404\b|not found/i.test(String(error?.message || ""));
			console.warn(`Falling back to local resume store for updateResume(${id})`, error);
			return { updated: false, notFound: isNotFound };
		}
	},

	// 4. DELETE: /resumes/{id}
	deleteResume: async (id: string) => {
		if (isStandaloneMode() || !VITE_AI_BASE_URL_DEV) {
			localResumeStore.delete(id);
			return;
		}
		try {
			await request<void>(`/resumes/${id}`, {
				method: "DELETE",
			});
		} catch (error) {
			console.warn(`Falling back to local resume store for deleteResume(${id})`, error);
			localResumeStore.delete(id);
		}
	},

	// 5. POST: /resumes
	createResume: async (data: {
		name: string;
		slug: string;
		tags?: string[];
		data?: ResumeData;
		isPublic?: boolean;
		withSampleData?: boolean;
	}) => {
		if (isStandaloneMode() || !VITE_AI_BASE_URL_DEV) {
			return localResumeStore.create(data);
		}
		try {
			const res = await request<{ id: string }>("/resumes", {
				method: "POST",
				body: JSON.stringify(data),
			});
			if (res?.id) {
				const resumeData = data.data || defaultResumeData;
				// Persist in local store so local getters immediately find all populated sections
				localResumeStore.save({
					id: res.id,
					name: data.name || "Untitled Resume",
					slug: data.slug || `resume-${Date.now()}`,
					tags: data.tags || [],
					data: resumeData,
					isPublic: Boolean(data.isPublic),
					isLocked: false,
					createdAt: new Date(),
					updatedAt: new Date(),
				});

				// Also issue PUT /resumes/{id} with the complete data in case backend POST only created metadata
				try {
					await request<void>(`/resumes/${res.id}`, {
						method: "PUT",
						body: JSON.stringify({
							name: data.name,
							data: resumeData,
						}),
					});
				} catch (putErr) {
					console.warn("Could not sync resume sections to remote DB immediately:", putErr);
				}

				return res;
			}
			return localResumeStore.create(data);
		} catch (error) {
			console.warn("Falling back to local resume store for createResume", error);
			return localResumeStore.create(data);
		}
	},

	// 5a. POST: /resumes (always hit remote backend when VITE_AI_BASE_URL_DEV is set so AI endpoints have a real DB UUID)
	createRemoteResume: async (data: {
		name: string;
		slug: string;
		tags?: string[];
		data?: ResumeData;
		isPublic?: boolean;
		withSampleData?: boolean;
	}): Promise<{ id: string }> => {
		const res = await request<{ id: string }>("/resumes", {
			method: "POST",
			body: JSON.stringify(data),
		});
		if (res?.id) {
			const resumeData = data.data || defaultResumeData;
			localResumeStore.save({
				id: res.id,
				name: data.name || "Untitled Resume",
				slug: data.slug || `resume-${Date.now()}`,
				tags: data.tags || [],
				data: resumeData,
				isPublic: Boolean(data.isPublic),
				isLocked: false,
				createdAt: new Date(),
				updatedAt: new Date(),
			});
			try {
				await request<void>(`/resumes/${res.id}`, {
					method: "PUT",
					body: JSON.stringify({
						name: data.name,
						data: resumeData,
					}),
				});
			} catch (putErr) {
				console.warn("Could not sync resume sections to remote DB immediately:", putErr);
			}
		}
		return res;
	},

	// 6. POST: /resumes/{id}/duplicate
	duplicateResume: async (id: string, overrides: { name?: string; slug?: string; tags?: string[] } = {}) => {
		if (isStandaloneMode() || !VITE_AI_BASE_URL_DEV) {
			return localResumeStore.duplicate(id, overrides);
		}
		try {
			return await request<{ id: string }>(`/resumes/${id}/duplicate`, {
				method: "POST",
				body: JSON.stringify(overrides),
			});
		} catch (error) {
			console.warn(`Falling back to local resume store for duplicateResume(${id})`, error);
			return localResumeStore.duplicate(id, overrides);
		}
	},

	// 7. GET: /resumes/statistics (Dashboard summary)
	fetchStatistics: async () => {
		if (isStandaloneMode() || !VITE_AI_BASE_URL_DEV) {
			return localResumeStore.getStatistics();
		}
		try {
			const stats = await request<ResumeStatistics>("/resumes/statistics");
			return stats;
		} catch (error) {
			console.warn("Falling back to local resume statistics", error);
			return localResumeStore.getStatistics();
		}
	},

	// 7a. GET: /resume/statistics/{id} (Individual resume statistics)
	fetchResumeStatistics: async (id: string) => {
		try {
			const stats = await request<any>(`/resume/statistics/${id}`);
			return {
				...stats,
				lastViewedAt: stats.lastViewedAt ? new Date(stats.lastViewedAt) : null,
				lastDownloadedAt: stats.lastDownloadedAt ? new Date(stats.lastDownloadedAt) : null,
			};
		} catch (error) {
			console.warn(`Failed to fetch statistics for resume ${id}, returning mock data.`, error);
			return {
				isPublic: false,
				views: 0,
				downloads: 0,
				lastViewedAt: null,
				lastDownloadedAt: null,
			};
		}
	},

	// 8. POST: /resumes/{id}/set-password
	setPassword: (id: string, password: string) =>
		request<void>(`/resumes/${id}/set-password`, {
			method: "POST",
			body: JSON.stringify({ password }),
		}),

	// 9. POST: /resumes/{id}/remove-password
	removePassword: (id: string) =>
		request<void>(`/resumes/${id}/remove-password`, {
			method: "POST",
		}),

	// 10. POST: /resumes/{id}/set-locked
	setLocked: (id: string, isLocked: boolean) =>
		request<void>(`/resumes/${id}/set-locked`, {
			method: "POST",
			body: JSON.stringify({ isLocked }),
		}),

	// 11. GET: /resumes/{id}/export
	exportResume: async (id: string, format: "pdf" | "docx", _data?: ResumeData): Promise<{ url: string }> => {
		if (isStandaloneMode() || !VITE_AI_BASE_URL_DEV) {
			return { url: `/printer/${id}?token=print&print=1` };
		}
		try {
			return await request<{ url: string }>(`/resumes/${id}/export?format=${format}`, {
				method: "GET",
			});
		} catch (error) {
			// Gracefully fallback to client-side printer route URL
			console.warn("[Export] Server export failed or not supported, falling back to printer route:", error);
			return { url: `/printer/${id}?token=print&print=1` };
		}
	},

	// 12. POST: /api/openapi/ai/generate-summary/{resume_id}
	generateAIContent: (payload: {
		resume_id: string;
		type: "summary" | "ExperienceDescription" | "ProjectsDescription" | "FinalReview";
		value: string;
	}) => {
		const path = openApiAiPath(`/generate-summary/${payload.resume_id}`);

		return request<Record<string, string>>(path, {
			method: "POST",
			body: JSON.stringify({
				type: payload.type,
				value: payload.value,
			}),
		});
	},

	// 12a. POST: /api/openapi/ai/story-to-bullet-points
	storyToBulletPoints: (payload: {
		story: string;
		role?: string;
		company?: string;
		section_type?: StorySectionType;
	}) => {
		const path = openApiAiPath("/story-to-bullet-points");

		return request<{ story_id: string; bullets: string[] }>(path, {
			method: "POST",
			body: JSON.stringify({
				story: payload.story,
				...(payload.role?.trim() ? { role: payload.role.trim() } : {}),
				...(payload.company?.trim() ? { company: payload.company.trim() } : {}),
				...(payload.section_type ? { section_type: payload.section_type } : {}),
			}),
		});
	},

	// 12b. POST: /api/openapi/ai/experience-story-interview
	conductStoryInterview: (payload: ConductExperienceStoryInterviewRequest) =>
		postStoryInterviewTurn("/experience-story-interview", payload),

	// 12c. POST: /api/openapi/ai/project-story-interview
	conductProjectStoryInterview: (payload: ConductProjectStoryInterviewRequest) =>
		postStoryInterviewTurn("/project-story-interview", payload),

	// 12d. POST: /api/openapi/ai/volunteering-story-interview
	conductVolunteeringStoryInterview: (payload: ConductVolunteeringStoryInterviewRequest) =>
		postStoryInterviewTurn("/volunteering-story-interview", payload),

	// 12e. POST: /api/openapi/ai/education-story-interview
	conductEducationStoryInterview: (payload: ConductEducationStoryInterviewRequest) =>
		postStoryInterviewTurn("/education-story-interview", payload),

	// 12f. POST: /api/openapi/ai/story-interview/sync
	syncStoryInterview: (payload: SyncStoryInterviewRequest) => {
		const path = openApiAiPath("/story-interview/sync");

		return request<SyncStoryInterviewResponse>(path, {
			method: "POST",
			body: JSON.stringify(payload),
		});
	},

	// 12g. POST: /api/openapi/ai/auto-summary
	generateAutoResumeSummary: (resume_id: string) => {
		const path = openApiAiPath("/auto-summary");

		return request<AutoResumeSummaryResponse>(path, {
			method: "POST",
			body: JSON.stringify({ resume_id }),
		});
	},

	// 13. GET: /analytics/users
	fetchUserAnalytics: (page: number, limit: number, startDate?: string, endDate?: string) => {
		const params = new URLSearchParams({ page: page.toString(), limit: limit.toString() });
		if (startDate) params.append("startDate", startDate);
		if (endDate) params.append("endDate", endDate);
		return request<UserAnalyticsResponse>(`/analytics/users?${params.toString()}`);
	},

	// 14. GET: /analytics/users/{user_id}/ai-invocations
	fetchUserAIInvocations: (userId: string | number, page: number, limit: number) =>
		request<AIInvocationsResponse>(`/analytics/users/${userId}/ai-invocations?page=${page}&limit=${limit}`),

	// 15. GET: /auth/me (Current user profile)
	fetchProfile: async () => {
		return request<{ id: string; email: string; name?: string }>("/auth/me");
	},

	// 16. POST: /ai/jd-match
	jdMatch: (payload: { resume_id: string; jd_text: string }) =>
		request<JDMatchResponse>(`${ZUVY_API_ROOT_URL}/ai/jd-match`, {
			method: "POST",
			body: JSON.stringify(payload),
		}),

	// 17. POST: /ai/jd-match-upload
	jdMatchUpload: (payload: { resume_upload: File; jd_text: string }) => {
		const token = getAuthToken();
		const formData = new FormData();
		formData.append("resume_upload", payload.resume_upload);
		formData.append("jd_text", payload.jd_text);

		return fetch(`${ZUVY_API_ROOT_URL}/ai/jd-match-upload`, {
			method: "POST",
			headers: {
				...(token ? { Authorization: `Bearer ${token}` } : {}),
			},
			body: formData,
		}).then(async (res) => {
			if (res.status === 401) {
				if (typeof window !== "undefined" && token) {
					try {
						window.sessionStorage.setItem(UNAUTHORIZED_FLAG_KEY, "1");
					} catch { /* ignore */ }
					window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: { url: `${ZUVY_API_ROOT_URL}/ai/jd-match-upload` } }));
				}
				throw new Error("Unauthorized");
			}
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(err.message || `Request failed with status ${res.status}`);
			}
			return res.json() as Promise<JDMatchResponse>;
		});
	},

	// 18. POST: /ai/resume-upload
	resumeUpload: (payload: { resume_upload: File }) => {
		const token = getAuthToken();
		const formData = new FormData();
		formData.append("resume_upload", payload.resume_upload);

		return fetch(`${ZUVY_API_ROOT_URL}/ai/resume-upload`, {
			method: "POST",
			headers: {
				...(token ? { Authorization: `Bearer ${token}` } : {}),
			},
			body: formData,
		}).then(async (res) => {
			if (res.status === 401) {
				if (typeof window !== "undefined" && token) {
					try {
						window.sessionStorage.setItem(UNAUTHORIZED_FLAG_KEY, "1");
					} catch { /* ignore */ }
					window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: { url: `${ZUVY_API_ROOT_URL}/ai/resume-upload` } }));
				}
				throw new Error("Unauthorized");
			}
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(err.message || `Request failed with status ${res.status}`);
			}
			return res.json() as Promise<any>;
		});
	},

	// 19. POST: /ai/onboarding-jd-match
	onboardingJdMatch: (payload: { jd_text: string; onboarding_questions: any; onboarding_answers: any }) =>
		request<any>(`${ZUVY_API_ROOT_URL}/ai/onboarding-jd-match`, {
			method: "POST",
			body: JSON.stringify(payload),
		}),

	// 20. POST: /ai/tailor-resume
	tailorResume: (payload: { jd_match_id: string; template?: string }) =>
		request<any>(`${ZUVY_API_ROOT_URL}/ai/tailor-resume`, {
			method: "POST",
			body: JSON.stringify({ jd_match_id: payload.jd_match_id }),
		}),

	// 21. GET: /analytics/key-usage
	fetchKeyUsage: (startDate?: string, endDate?: string) => {
		const params = new URLSearchParams();
		if (startDate) params.append("startDate", startDate);
		if (endDate) params.append("endDate", endDate);
		const qs = params.toString();
		return request<KeyUsageResponse>(`/analytics/key-usage${qs ? `?${qs}` : ""}`);
	},

	// 22. GET: /analytics/jd-matches
	fetchJdMatches: (startDate?: string, endDate?: string) => {
		const params = new URLSearchParams();
		if (startDate) params.append("startDate", startDate);
		if (endDate) params.append("endDate", endDate);
		const qs = params.toString();
		return request<JDMatchesResponse>(`/analytics/jd-matches${qs ? `?${qs}` : ""}`);
	},

	// 23. GET: /analytics/resume-clicks
	fetchResumeClicks: (startDate?: string, endDate?: string) => {
		const params = new URLSearchParams();
		if (startDate) params.append("startDate", startDate);
		if (endDate) params.append("endDate", endDate);
		const qs = params.toString();
		return request<ResumeClicksResponse>(`/analytics/resume-clicks${qs ? `?${qs}` : ""}`);
	},

	// 24. GET: /analytics/error-counts
	fetchErrorCounts: (startDate?: string, endDate?: string) => {
		const params = new URLSearchParams();
		if (startDate) params.append("startDate", startDate);
		if (endDate) params.append("endDate", endDate);
		const qs = params.toString();
		return request<ErrorCountsResponse>(`/analytics/error-counts${qs ? `?${qs}` : ""}`);
	},

	// 25. GET: /openapi/analytics/summary
	fetchAnalyticsSummary: (startDate?: string, endDate?: string) => {
		const params = new URLSearchParams();
		if (startDate) params.append("startDate", startDate);
		if (endDate) params.append("endDate", endDate);
		const qs = params.toString();
		return request<AnalyticsSummaryResponse>(`/analytics/summary${qs ? `?${qs}` : ""}`);
	},

	// 26. GET: /openapi/analytics/ai-usage-split
	fetchAiUsageSplit: (startDate?: string, endDate?: string) => {
		const params = new URLSearchParams();
		if (startDate) params.append("startDate", startDate);
		if (endDate) params.append("endDate", endDate);
		const qs = params.toString();
		return request<AIUsageSplitResponse>(`/analytics/ai-usage-split${qs ? `?${qs}` : ""}`);
	},
};