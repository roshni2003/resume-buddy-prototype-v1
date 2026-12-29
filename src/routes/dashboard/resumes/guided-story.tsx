import { toast } from "sonner";
import {
	ArrowLeft,
	ArrowRight,
	Check,
	CheckCircle,
	Circle,
	Compass,
	Edit3,
	FileText,
	Mic,
	MicOff,
	RefreshCw,
	Sparkles,
	Layers,
	Target,
	HelpCircle,
	Lightbulb,
	Send,
	Flame,
	Plus,
	Trash2,
	Camera,
	Upload,
	User,
	Palette,
	Download,
	ChevronDown,
	ChevronRight,
	Briefcase,
	FolderGit2,
	GraduationCap,
	HeartHandshake,
	X,
	ExternalLink,
	LogOut,
	Volume2,
	VolumeX,
	Key,
	Pencil,
	Undo2,
	RotateCcw,
	Loader2,
} from "lucide-react";
import { motion } from "framer-motion";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { zodValidator } from "@tanstack/zod-adapter";
import { useState, useEffect, useRef } from "react";
import z from "zod";
import { localResumeStore } from "@/utils/local-resumes";
import { mixpanelService } from "@/utils/mixpanel";
import {
	api,
	type StoryInterviewConversationPayload,
	type StoryInterviewTurnPayload,
	type StorySectionType,
} from "@/utils/api";
import { slugify } from "@/utils/string";
import { templates } from "@/dialogs/resume/template/data";
import { defaultResumeData, type ResumeData } from "@/schema/resume/data";
import { cn } from "@/utils/style";
import { InlineEditableText } from "@/components/resume/shared/inline-editable-text";
import { ReviewDrawer } from "@/components/ui/review-drawer";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import previewStyles from "@/components/resume/preview.module.css";
import { AnimatedEyes, DeadEyes } from "@/routes/builder/$resumeId/-components/animated-eyes";
import type { FinalReviewResult } from "@/components/resume/store/resume";
import { useAuth } from "@/hooks/useAuth";
import {
	isValidEmail,
	isValidOptionalPhone,
	getEmailValidationError,
	getPhoneValidationError,
	getTextValidationError,
	getNameValidationError,
	getCharacterOnlyValidationError,
	sanitizeToCharactersOnly,
	sanitizePhoneInput,
	getDatePeriodValidationError,
} from "@/utils/validation";
import { voiceAssistant, formatAchievementBullet } from "@/utils/voice-assistant";
import {
	generateBulletsWithDeepSeek,
	extractTopicsFromStory,
	conductStoryInterviewBySection,
	syncStoryInterviewSession,
	detectExperienceLevel,
} from "@/utils/deepseek-client";
import { getStoredUserProfile } from "@/utils/auth-token";

const searchSchema = z.object({
	step: z.enum(["direction", "outline", "plan"]).optional(),
	resumeId: z.string().optional(),
});

export const Route = createFileRoute("/dashboard/resumes/guided-story")({
	component: GuidedStoryRoute,
	validateSearch: zodValidator(searchSchema),
});

type WorkspaceTab = "plan" | "stories" | "details" | "export";
type OutlineCategory = "work" | "projects" | "education" | "volunteer";

const STORY_INTERVIEW_STORAGE_KEY = "resume_buddy_story_interview_session";
const MAX_FINAL_REVIEW_ATTEMPTS = 2;

/**
 * Shared Final Review CTA button with animated/dead eye status and daily 2-attempt limit tooltip.
 */
function FinalReviewButton({
	isRunning,
	reviewAttempts,
	onClick,
	label,
	className,
	hideLabelOnMobile = false,
	dataTour,
}: {
	isRunning: boolean;
	reviewAttempts: number;
	onClick: () => void;
	label: string;
	className?: string;
	hideLabelOnMobile?: boolean;
	dataTour?: string;
}) {
	const limitReached = reviewAttempts >= MAX_FINAL_REVIEW_ATTEMPTS;

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<div
					className={cn("shrink-0", limitReached && "cursor-not-allowed")}
					onClick={() => {
						if (!isRunning && limitReached) {
							toast.error("🚫 Review limit reached. Resets at 12 AM.");
						}
					}}
				>
					<button
						type="button"
						disabled={isRunning || limitReached}
						onClick={onClick}
						data-tour={dataTour}
						className={cn(
							"inline-flex items-center gap-2 rounded-xl font-bold border-0 shadow-sm transition-all duration-300",
							limitReached
								? "!bg-gray-400 !text-white hover:!bg-gray-400 cursor-not-allowed pointer-events-none"
								: "bg-gradient-to-r from-indigo-600 to-purple-600 text-white hover:from-indigo-700 hover:to-purple-700 cursor-pointer active:scale-95",
							isRunning && "scale-[0.98] brightness-90 pointer-events-none",
							className
						)}
					>
						{isRunning ? (
							<Loader2 className="size-4 animate-spin" />
						) : limitReached ? (
							<DeadEyes />
						) : (
							<motion.div whileHover={{ scale: 1.1 }}>
								<AnimatedEyes />
							</motion.div>
						)}
						<span className={hideLabelOnMobile ? "hidden sm:inline" : undefined}>{label}</span>
					</button>
				</div>
			</TooltipTrigger>
			{reviewAttempts === 1 && <TooltipContent>⚠️ One attempt left only!</TooltipContent>}
			{limitReached && <TooltipContent>🚫 Review limit reached. Resets at 12 AM.</TooltipContent>}
		</Tooltip>
	);
}

function mapCategoryToSectionType(category?: OutlineCategory): StorySectionType {
	if (category === "projects") return "project";
	if (category === "education") return "education";
	if (category === "volunteer") return "volunteering";
	return "experience";
}

interface TopicTokenUsage {
	input_tokens: number;
	output_tokens: number;
	total_tokens: number;
}

function extractTurnTokenUsage(
	usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number } | null
): TopicTokenUsage {
	const input_tokens = Number(usage?.input_tokens || 0);
	const output_tokens = Number(usage?.output_tokens || 0);
	const rawTotal = Number(usage?.total_tokens || 0);
	const total_tokens = rawTotal > 0 ? rawTotal : input_tokens + output_tokens;
	return { input_tokens, output_tokens, total_tokens };
}

function addTopicTokenUsage(prev: TopicTokenUsage | undefined, turn: TopicTokenUsage): TopicTokenUsage {
	return {
		input_tokens: (prev?.input_tokens || 0) + turn.input_tokens,
		output_tokens: (prev?.output_tokens || 0) + turn.output_tokens,
		total_tokens: (prev?.total_tokens || 0) + turn.total_tokens,
	};
}

interface StoredTopicConversation {
	topic: string;
	ready: boolean;
	bullet_drafts: string[];
	turns: StoryInterviewTurnPayload[];
	apiHistory: Array<{ role: "user" | "assistant"; content: string }>;
	tokenUsage?: TopicTokenUsage;
}

interface StoryInterviewSessionState {
	storyId: string;
	entryId: string;
	interviewType: StorySectionType;
	roleTitle: string;
	companyName: string;
	startedAt: number;
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
	extractedTopics: Array<{ id: string; text: string; selected: boolean }>;
	drilldownTopicIndex: number;
	currentTopicQuestion: string;
	currentTopicStatus: "valid" | "invalid_input" | "needs_more_info" | null;
	currentMissingArea: string | null;
	currentErrorMessage: string | null;
	conversations: Record<string, StoredTopicConversation>;
}

interface OutlineEntry {
	id: string;
	category: OutlineCategory;
	title: string;
	organization?: string;
	dates?: string;
	description?: string;
	points?: string[];
	answers?: string[];
	priorityScore?: number;
}

interface PlanItem {
	id: string;
	title: string;
	description: string;
	status: "Completed" | "In progress" | "Not started" | "Needs review";
	tab: WorkspaceTab;
}

interface StoryItem {
	id: string;
	companyOrProject: string;
	type: "project" | "work" | "internship" | "education";
	role: string;
	contribution: string;
	problem: string;
	approach: string;
	evidenceResult: string;
	finalBullets: string[];
	status: "draft" | "approved";
}

export function GuidedStoryRoute() {
	const navigate = useNavigate();
	const search = Route.useSearch();
	const { logout } = useAuth();
	const [isRunningFinalReview, setIsRunningFinalReview] = useState(false);
	const [finalReviewResult, setFinalReviewResult] = useState<FinalReviewResult | null>(null);
	const [showFinalReviewDrawer, setShowFinalReviewDrawer] = useState(false);
	const [reviewAttempts, setReviewAttempts] = useState<number>(0);

	// Wizard Stages: direction (Step 1) -> outline (Step 2) -> plan (Step 3 / Editor)
	const [wizardStep, setWizardStep] = useState<"direction" | "outline" | "plan">(() => {
		if (search?.step) return search.step;
		return "direction";
	});

	useEffect(() => {
		if (search?.step) {
			setWizardStep(search.step);
		}
	}, [search?.step]);

	// Listen for template changes across the app
	useEffect(() => {
		const handleTemplateChange = () => {
			try {
				const draft = localStorage.getItem("resume_buddy_guided_story_draft");
				if (draft) {
					const parsed = JSON.parse(draft);
					if (parsed.selectedTemplate) {
						setSelectedTemplate(parsed.selectedTemplate);
					}
				}
			} catch {
				// ignore
			}
		};

		window.addEventListener("resume_template_changed", handleTemplateChange);
		return () => {
			window.removeEventListener("resume_template_changed", handleTemplateChange);
		};
	}, []);

	const isStartingFresh = !search?.resumeId && (search?.step === "direction" || !search?.step);
	const isHydratingRef = useRef(false);

	// Load specific resume when resumeId search parameter is provided
	useEffect(() => {
		if (!search?.resumeId) return;
		let cancelled = false;
		const targetId = search.resumeId;
		setCreatedResumeId(targetId);
		isHydratingRef.current = true;

		(async () => {
			try {
				const resumeItem = await api.fetchResume(targetId);
				if (cancelled || !resumeItem?.data) return;
				const data = resumeItem.data;

				setFullName(data.basics?.name || "");
				setTargetRole(data.basics?.headline || "");
				setContactEmail(data.basics?.email || "");
				setContactPhone(data.basics?.phone || "");
				setContactLocation(data.basics?.location || "");

				const profileLinks = (data.sections?.profiles?.items || [])
					.map((p: any) => p.website?.url || p.username)
					.filter(Boolean)
					.join(", ");
				setContactLinks(profileLinks || data.basics?.website?.url || "");

				const summaryText = data.summary?.content
					? data.summary.content.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
					: "";
				setProfessionalSummary(summaryText);

				const loadedSkills = (data.sections?.skills?.items || [])
					.map((s: any) => s.name)
					.filter(Boolean);
				setSkillsList(loadedSkills);

				if (data.metadata?.template) {
					setSelectedTemplate(data.metadata.template);
				}

				const parseBullets = (html?: string) => {
					if (!html) return [];
					return html
						.replace(/<\/(li|p|div|br)>/gi, "\n")
						.replace(/<[^>]*>/g, "")
						.split("\n")
						.map((b) => b.replace(/^[•\-*]\s*/, "").trim())
						.filter(Boolean);
				};

				// Parse sections into outline entries
				const loadedEntries: OutlineEntry[] = [];

				// 1. Experience (Work)
				if (data.sections?.experience?.items) {
					data.sections.experience.items.forEach((exp: any, idx: number) => {
						const bullets = parseBullets(exp.description);
						loadedEntries.push({
							id: exp.id || `work_${idx}`,
							category: "work",
							title: exp.position || exp.company || "Role",
							organization: exp.company || "",
							dates: exp.period || "",
							description: bullets.join(". "),
							points: bullets,
						});
					});
				}

				// 2. Projects
				if (data.sections?.projects?.items) {
					data.sections.projects.items.forEach((proj: any, idx: number) => {
						const bullets = parseBullets(proj.description);
						const cleanRole =
							typeof proj.role === "string" && !/<[^>]+>/.test(proj.role) && proj.role.length <= 100
								? proj.role.trim()
								: "";
						loadedEntries.push({
							id: proj.id || `proj_${idx}`,
							category: "projects",
							title: proj.name || "Project",
							organization: cleanRole,
							dates: proj.period || "",
							description: bullets.join(". "),
							points: bullets,
						});
					});
				}

				// 3. Education
				if (data.sections?.education?.items) {
					data.sections.education.items.forEach((edu: any, idx: number) => {
						loadedEntries.push({
							id: edu.id || `edu_${idx}`,
							category: "education",
							title: edu.degree || edu.area || "Degree",
							organization: edu.school || "",
							dates: edu.period || "",
							points: [],
						});
					});
				}

				// 4. Volunteer
				if (data.sections?.volunteer?.items) {
					data.sections.volunteer.items.forEach((vol: any, idx: number) => {
						const bullets = parseBullets(vol.description);
						loadedEntries.push({
							id: vol.id || `vol_${idx}`,
							category: "volunteer",
							title: vol.position || vol.organization || "Volunteer",
							organization: vol.organization || "",
							dates: vol.period || "",
							description: bullets.join(". "),
							points: bullets,
						});
					});
				}

				setOutlineEntries(loadedEntries);

				const workEntries = loadedEntries.filter((e) => e.category === "work");
				if (workEntries.length > 0) {
					setStories(
						workEntries.map((w, idx) => ({
							id: `story_${idx}`,
							companyOrProject: w.organization ? `${w.title} at ${w.organization}` : w.title,
							type: "work",
							role: w.title,
							contribution: w.description || `Work as ${w.title}`,
							problem: "",
							approach: "",
							evidenceResult: "",
							finalBullets: w.points && w.points.length > 0 ? w.points : [],
							status: "approved",
						}))
					);
				}
			} catch (err: any) {
				console.warn("Failed to load specific resume by ID:", err);
				if (err?.status === 404 || /\b404\b|not found/i.test(String(err?.message || ""))) {
					setCreatedResumeId(null);
				}
			} finally {
				setTimeout(() => {
					isHydratingRef.current = false;
				}, 100);
			}
		})();

		return () => {
			cancelled = true;
		};
	}, [search?.resumeId]);

	// Clear any residual draft/outline data when starting a brand-new resume from scratch
	useEffect(() => {
		if (isStartingFresh && typeof window !== "undefined") {
			try {
				localStorage.removeItem("resume_buddy_guided_story_draft");
				localStorage.removeItem("resume_buddy_outline_entries");
				localStorage.removeItem(STORY_INTERVIEW_STORAGE_KEY);
			} catch { }
		}
	}, [isStartingFresh]);

	// Navigation Tabs inside Workspace (Step 3)
	const [activeTab, setActiveTab] = useState<WorkspaceTab>("plan");

	// Step 1: Direction State
	const [targetRole, setTargetRole] = useState(() => {
		if (typeof window === "undefined" || isStartingFresh || search?.resumeId) return "";
		if (search?.step !== "plan") return "";
		try {
			const saved = localStorage.getItem("resume_buddy_guided_story_draft");
			if (saved) {
				const p = JSON.parse(saved);
				if (p.targetRole) return p.targetRole;
			}
		} catch { }
		return "";
	});
	const [jobDescription, setJobDescription] = useState("");
	const [showJobDescription, setShowJobDescription] = useState(false);
	const [isAudioMuted, setIsAudioMuted] = useState(false);

	// Global Text-to-Speech voice synthesis helper
	const speakText = (text: string) => {
		if (isAudioMuted || typeof window === "undefined" || !("speechSynthesis" in window)) return;
		try {
			window.speechSynthesis.cancel();
			const utterance = new SpeechSynthesisUtterance(text);
			utterance.rate = 1.0;
			utterance.pitch = 1.0;
			utterance.lang = "en-US";
			window.speechSynthesis.speak(utterance);
		} catch (e) {
			console.warn("Speech synthesis error:", e);
		}
	};

	// Auto-speak questions when entering a step or changing active question
	useEffect(() => {
		if (wizardStep === "direction") {
			const timer = setTimeout(() => {
				speakText("What role are you targeting? Tell Zoe the role you are aiming for.");
			}, 400);
			return () => clearTimeout(timer);
		} else if (wizardStep === "outline") {
			const timer = setTimeout(() => {
				speakText("What can we draw from? Tell me about yourself and the work you have done so far.");
			}, 400);
			return () => clearTimeout(timer);
		}
	}, [wizardStep]);

	// Step 2: Story Collection State
	const [rawStoryText, setRawStoryText] = useState("");
	const [isAnalyzingStory, setIsAnalyzingStory] = useState(false);
	const [activeInputMode, setActiveInputMode] = useState<"natural_story" | "manual_tabs">("natural_story");
	const [zoeFeedbackMessage, setZoeFeedbackMessage] = useState<string | null>(null);

	// Step 2 Manual Outline State
	const [outlineCategory, setOutlineCategory] = useState<OutlineCategory>("work");
	const [workTitle, setWorkTitle] = useState("");
	const [workCompany, setWorkCompany] = useState("");
	const [workDates, setWorkDates] = useState("");

	const [projectTitle, setProjectTitle] = useState("");
	const [projectTech, setProjectTech] = useState("");
	const [projectDates, setProjectDates] = useState("");

	const [eduDegree, setEduDegree] = useState("");
	const [eduSchool, setEduSchool] = useState("");
	const [eduDates, setEduDates] = useState("");

	const [volRole, setVolRole] = useState("");
	const [volOrg, setVolOrg] = useState("");
	const [volDates, setVolDates] = useState("");

	const [outlineEntries, setOutlineEntries] = useState<OutlineEntry[]>(() => {
		if (typeof window === "undefined" || isStartingFresh || search?.resumeId) return [];
		if (search?.step !== "plan") return [];
		try {
			const saved = localStorage.getItem("resume_buddy_outline_entries");
			if (saved) {
				const parsed = JSON.parse(saved);
				if (Array.isArray(parsed)) {
					return parsed.map((entry: OutlineEntry) => ({
						...entry,
						organization:
							entry.organization && !/<[^>]+>/.test(entry.organization) && entry.organization.length <= 100
								? entry.organization
								: "",
					}));
				}
			}
		} catch { }
		return [];
	});

	// History stack for Undo in Step 2: "What can we draw from?"
	const [outlineHistory, setOutlineHistory] = useState<OutlineEntry[][]>([]);

	const pushOutlineSnapshot = (entries: OutlineEntry[]) => {
		setOutlineHistory((prev) => [...prev.slice(-20), entries]);
	};

	const handleUndoOutline = () => {
		if (outlineHistory.length === 0) {
			toast.info("Nothing to undo");
			return;
		}
		const previousState = outlineHistory[outlineHistory.length - 1];
		setOutlineHistory((prev) => prev.slice(0, -1));
		setOutlineEntries(previousState);
		toast.success("Changes undone");
	};

	// Keyboard shortcut for Undo (Ctrl+Z / Cmd+Z) during Step 2
	useEffect(() => {
		if (wizardStep !== "outline") return;

		const handleKeyDown = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
				const activeTag = (document.activeElement?.tagName || "").toLowerCase();
				if (activeTag === "input" || activeTag === "textarea") {
					return; // Allow standard input undo when focused inside an input field
				}
				e.preventDefault();
				handleUndoOutline();
			}
		};

		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [wizardStep, outlineHistory]);

	const [showVoiceOption, setShowVoiceOption] = useState(false);
	const [isSpeakingOutline, setIsSpeakingOutline] = useState(false);

	// Experience confirmation screen states
	const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
	const [isAddingManual, setIsAddingManual] = useState(false);
	const [newManualTitle, setNewManualTitle] = useState("");
	const [newManualCategory, setNewManualCategory] = useState<OutlineCategory>("work");
	const [newManualOrg, setNewManualOrg] = useState("");
	const [newManualDesc, setNewManualDesc] = useState("");

	// Resume editor states
	const [fullName, setFullName] = useState(() => {
		if (typeof window === "undefined" || isStartingFresh || search?.resumeId) return "";
		if (search?.step !== "plan") return "";
		try {
			const saved = localStorage.getItem("resume_buddy_guided_story_draft");
			if (saved) {
				const p = JSON.parse(saved);
				if (p.fullName) return p.fullName;
			}
		} catch { }
		return "";
	});
	const [createdResumeId, setCreatedResumeId] = useState<string | null>(() => {
		if (search?.resumeId) return search.resumeId;
		if (typeof window === "undefined" || isStartingFresh) return null;
		if (search?.step !== "plan") return null;
		try {
			const saved = localStorage.getItem("resume_buddy_guided_story_draft");
			if (saved) {
				const p = JSON.parse(saved);
				if (p.createdResumeId) return p.createdResumeId;
			}
		} catch { }
		return null;
	});

	const readDailyReviewAttempts = (key: string): number => {
		if (typeof window === "undefined") return 0;
		const attemptsKey = `resume-review-attempts-${key}`;
		const resetKey = `resume-review-reset-date-${key}`;
		const today = new Date().toDateString();
		const savedResetDate = localStorage.getItem(resetKey);
		if (savedResetDate !== today) {
			localStorage.setItem(attemptsKey, JSON.stringify(0));
			localStorage.setItem(resetKey, today);
			return 0;
		}
		try {
			const parsed = Number(JSON.parse(localStorage.getItem(attemptsKey) || "0"));
			return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
		} catch {
			return 0;
		}
	};

	const saveDailyReviewAttempts = (key: string, attempts: number) => {
		if (typeof window === "undefined") return;
		const today = new Date().toDateString();
		localStorage.setItem(`resume-review-attempts-${key}`, JSON.stringify(attempts));
		localStorage.setItem(`resume-review-reset-date-${key}`, today);
	};

	useEffect(() => {
		const activeKey = createdResumeId || search?.resumeId || "guided-draft";
		const draftCount = readDailyReviewAttempts("guided-draft");
		const resumeCount = activeKey === "guided-draft" ? draftCount : readDailyReviewAttempts(activeKey);
		const syncedCount = activeKey !== "guided-draft" && draftCount > resumeCount ? draftCount : resumeCount;
		if (activeKey !== "guided-draft" && syncedCount > resumeCount) {
			saveDailyReviewAttempts(activeKey, syncedCount);
		}
		setReviewAttempts(syncedCount);
	}, [createdResumeId, search?.resumeId]);
	const [pictureUrl, setPictureUrl] = useState("");
	const [showPicture, setShowPicture] = useState(true);
	const [pictureShape, setPictureShape] = useState<"circle" | "rounded" | "square">("circle");
	const [selectedTemplate, setSelectedTemplate] = useState(() => {
		if (typeof window === "undefined" || isStartingFresh || search?.resumeId) return "Azurill";
		if (search?.step !== "plan") return "Azurill";
		try {
			const saved = localStorage.getItem("resume_buddy_guided_story_draft");
			if (saved) {
				const p = JSON.parse(saved);
				if (p.selectedTemplate) return p.selectedTemplate;
			}
		} catch { }
		return "Azurill";
	});
	const [showTemplateModal, setShowTemplateModal] = useState(false);
	const [savedToLibrary, setSavedToLibrary] = useState(false);

	// Stories & Interactive Chat State
	const [stories, setStories] = useState<StoryItem[]>([]);
	const [selectedExperienceId, setSelectedExperienceId] = useState<string | null>(null);
	const [experienceAnswers, setExperienceAnswers] = useState<Record<string, string[]>>({});
	const [experienceInputText, setExperienceInputText] = useState("");
	const [isSubmittingAnswer, setIsSubmittingAnswer] = useState(false);
	const [isSpeakingAnswer, setIsSpeakingAnswer] = useState(false);

	// Final summary and confirmation review modal state (Section 10, 11, 12)
	const [showFinalSummaryModal, setShowFinalSummaryModal] = useState(false);
	const [editingPointKey, setEditingPointKey] = useState<string | null>(null);
	const [editingPointText, setEditingPointText] = useState("");
	const [addingPointEntryId, setAddingPointEntryId] = useState<string | null>(null);
	const [newPointInputText, setNewPointInputText] = useState("");

	// UI Toggle: hide resume preview
	const [hideResumePreview, setHideResumePreview] = useState(false);
	const [storyCategoryFilter, setStoryCategoryFilter] = useState<"all" | "work" | "projects">("all");
	const [activeExplorationQuestionIndex, setActiveExplorationQuestionIndex] = useState<Record<string, number>>({});
	const [editingDetailEntryId, setEditingDetailEntryId] = useState<string | null>(null);
	const [showHowZoeHelpsModal, setShowHowZoeHelpsModal] = useState(false);
	const [professionalSummary, setProfessionalSummary] = useState("");
	const [isEditingSummary, setIsEditingSummary] = useState(false);
	const [hasUserEditedSummary, setHasUserEditedSummary] = useState(false);
	const [isGeneratingSummary, setIsGeneratingSummary] = useState(false);
	const [summaryProfileType, setSummaryProfileType] = useState<"fresher" | "experienced" | null>(null);
	const autoSummaryAttemptedKeyRef = useRef<string | null>(null);

	// Stories view mode: "overview" | "interview" (active question-answer) | "checklist" ("Here's what I heard") | "topic_drilldown" (asking about each topic one by one)
	const [storiesViewMode, setStoriesViewMode] = useState<"overview" | "interview" | "checklist" | "topic_drilldown">("overview");
	const [interviewActiveEntryId, setInterviewActiveEntryId] = useState<string | null>(null);

	// "Here's what I heard" extracted points checklist state
	const [extractedTopics, setExtractedTopics] = useState<Array<{ id: string; text: string; selected: boolean }>>([]);
	const [customTopicInput, setCustomTopicInput] = useState("");
	const [isAddingCustomTopic, setIsAddingCustomTopic] = useState(false);
	const [isExtractingTopics, setIsExtractingTopics] = useState(false);

	// Topic Drilldown state (asking questions for each checked topic one by one)
	const [drilldownTopicIndex, setDrilldownTopicIndex] = useState(0);
	const [currentTopicQuestion, setCurrentTopicQuestion] = useState("");
	const [isLoadingTopicQuestion, setIsLoadingTopicQuestion] = useState(false);
	const [isSyncingInterview, setIsSyncingInterview] = useState(false);
	const [interviewSyncError, setInterviewSyncError] = useState<string | null>(null);
	const [storyInterviewSession, setStoryInterviewSession] = useState<StoryInterviewSessionState | null>(() => {
		if (typeof window === "undefined" || isStartingFresh || search?.resumeId) return null;
		if (search?.step !== "plan") return null;
		try {
			const saved = localStorage.getItem(STORY_INTERVIEW_STORAGE_KEY);
			if (saved) return JSON.parse(saved) as StoryInterviewSessionState;
		} catch { }
		return null;
	});
	const storyInterviewSessionRef = useRef<StoryInterviewSessionState | null>(storyInterviewSession);
	const [interviewTokenUsage, setInterviewTokenUsage] = useState<{
		inputTokens: number;
		outputTokens: number;
		totalTokens: number;
	}>(() => ({
		inputTokens: storyInterviewSession?.inputTokens || 0,
		outputTokens: storyInterviewSession?.outputTokens || 0,
		totalTokens: storyInterviewSession?.totalTokens || 0,
	}));

	const persistStoryInterviewSession = (nextSession: StoryInterviewSessionState | null) => {
		storyInterviewSessionRef.current = nextSession;
		setStoryInterviewSession(nextSession);
		setInterviewTokenUsage({
			inputTokens: nextSession?.inputTokens || 0,
			outputTokens: nextSession?.outputTokens || 0,
			totalTokens: nextSession?.totalTokens || 0,
		});
		if (typeof window !== "undefined") {
			try {
				if (nextSession) {
					localStorage.setItem(STORY_INTERVIEW_STORAGE_KEY, JSON.stringify(nextSession));
				} else {
					localStorage.removeItem(STORY_INTERVIEW_STORAGE_KEY);
				}
			} catch (err) {
				console.warn("Failed to persist story interview session:", err);
			}
		}
	};

	const resetStoryInterviewState = () => {
		persistStoryInterviewSession(null);
		setInterviewTokenUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
		setExtractedTopics([]);
		setDrilldownTopicIndex(0);
		setCurrentTopicQuestion("");
		setExperienceInputText("");
		setInterviewSyncError(null);
		setInterviewActiveEntryId(null);
		setStoriesViewMode("overview");
	};

	// Hydrate topic checklist & drilldown state if an unfinished interview session was restored from localStorage
	useEffect(() => {
		if (!storyInterviewSession) return;
		if (extractedTopics.length === 0 && storyInterviewSession.extractedTopics?.length > 0) {
			setExtractedTopics(storyInterviewSession.extractedTopics);
			setDrilldownTopicIndex(storyInterviewSession.drilldownTopicIndex || 0);
			if (storyInterviewSession.currentTopicQuestion) {
				setCurrentTopicQuestion(storyInterviewSession.currentTopicQuestion);
			}
			if (storyInterviewSession.entryId && !interviewActiveEntryId) {
				setInterviewActiveEntryId(storyInterviewSession.entryId);
			}
		}
	}, [storyInterviewSession]);

	// Quick Add Dialog for Projects / Volunteering / Education from Stories Overview
	const [quickAddSectionModalOpen, setQuickAddSectionModalOpen] = useState(false);
	const [quickAddCategory, setQuickAddCategory] = useState<OutlineCategory>("projects");
	const [quickAddTitle, setQuickAddTitle] = useState("");
	const [quickAddOrg, setQuickAddOrg] = useState("");
	const [quickAddDates, setQuickAddDates] = useState("");
	const [quickAddDescription, setQuickAddDescription] = useState("");

	// Auto-speak question when user opens an interview for an experience
	useEffect(() => {
		if (activeTab === "stories" && storiesViewMode === "interview" && interviewActiveEntryId) {
			const entry = outlineEntries.find((e) => e.id === interviewActiveEntryId) || outlineEntries[0];
			if (entry) {
				const q = getFocusedQuestionForExperience(entry);
				if (q?.question) {
					speakText(q.question);
				}
			}
		}
	}, [activeTab, storiesViewMode, interviewActiveEntryId]);
	const [showZoeSectionPrompt, setShowZoeSectionPrompt] = useState(true);
	const [activeSectionPromptType, setActiveSectionPromptType] = useState<"projects" | "education" | "volunteer">("projects");
	const [dismissedPlanSectionPrompt, setDismissedPlanSectionPrompt] = useState(false);
	const [isEditingResumeTitle, setIsEditingResumeTitle] = useState(false);
	const [tempResumeTitle, setTempResumeTitle] = useState("");
	// Tab 03: Supporting Details state (matching screenshot media_1795019454591_659f3f35.jpg)
	const [detailsSubTab, setDetailsSubTab] = useState<"contact" | "skills" | "summary">("contact");
	const [contactEmail, setContactEmail] = useState(() => {
		if (typeof window === "undefined" || isStartingFresh || search?.resumeId) return "";
		if (search?.step !== "plan") return "";
		try {
			const saved = localStorage.getItem("resume_buddy_guided_story_draft");
			if (saved) {
				const p = JSON.parse(saved);
				if (p.contactEmail) return p.contactEmail;
			}
		} catch { }
		return "";
	});
	const [contactPhone, setContactPhone] = useState(() => {
		if (typeof window === "undefined" || isStartingFresh || search?.resumeId) return "";
		if (search?.step !== "plan") return "";
		try {
			const saved = localStorage.getItem("resume_buddy_guided_story_draft");
			if (saved) {
				const p = JSON.parse(saved);
				if (p.contactPhone) return p.contactPhone;
			}
		} catch { }
		return "";
	});
	const [contactLocation, setContactLocation] = useState(() => {
		if (typeof window === "undefined" || isStartingFresh || search?.resumeId) return "";
		if (search?.step !== "plan") return "";
		try {
			const saved = localStorage.getItem("resume_buddy_guided_story_draft");
			if (saved) {
				const p = JSON.parse(saved);
				if (p.contactLocation) return p.contactLocation;
			}
		} catch { }
		return "";
	});
	const [contactLinks, setContactLinks] = useState(() => {
		if (typeof window === "undefined" || isStartingFresh || search?.resumeId) return "";
		if (search?.step !== "plan") return "";
		try {
			const saved = localStorage.getItem("resume_buddy_guided_story_draft");
			if (saved) {
				const p = JSON.parse(saved);
				if (p.contactLinks) return p.contactLinks;
			}
		} catch { }
		return "";
	});
	const [skillsList, setSkillsList] = useState<string[]>(() => {
		if (typeof window === "undefined" || isStartingFresh || search?.resumeId) return [];
		if (search?.step !== "plan") return [];
		try {
			const saved = localStorage.getItem("resume_buddy_guided_story_draft");
			if (saved) {
				const p = JSON.parse(saved);
				if (Array.isArray(p.skillsList)) return p.skillsList;
			}
		} catch { }
		return [];
	});
	const [newSkillInput, setNewSkillInput] = useState("");

	const [currentStep, setCurrentStep] = useState<
		"role_setup" | "pick_topic" | "describe_work" | "clarify_impact" | "generate_bullet" | "review_approve" | "success"
	>("pick_topic");
	const [activeStoryType, setActiveStoryType] = useState<"project" | "work" | "internship" | "education">("work");
	const [activeProjectName, setActiveProjectName] = useState("");
	const [activeContribution, setActiveContribution] = useState("");
	const [activeProblem, setActiveProblem] = useState("");
	const [activeEvidence, setActiveEvidence] = useState("");
	const [generatedBullet, setGeneratedBullet] = useState("");
	const [editedBullet, setEditedBullet] = useState("");
	const [isRecording, setIsRecording] = useState(false);
	const [chatInput, setChatInput] = useState("");

	// Calculate priority score for an experience based on target role relevance and strength
	const computeExperiencePriority = (entry: OutlineEntry, roleTarget = targetRole): number => {
		let score = 50; // base score
		const targetWords = (roleTarget || "Developer").toLowerCase().split(/\s+/).filter(Boolean);
		const titleLower = entry.title.toLowerCase();
		const descLower = (entry.description || "").toLowerCase();
		const orgLower = (entry.organization || "").toLowerCase();
		const combined = `${titleLower} ${descLower} ${orgLower}`;

		// Target role alignment (+30 to +50 points)
		for (const word of targetWords) {
			if (word.length > 2 && combined.includes(word)) {
				score += 25;
			}
		}

		// High-impact leadership and technical keywords (+15 to +30 points)
		if (combined.includes("lead") || combined.includes("senior") || combined.includes("architect")) score += 20;
		if (combined.includes("mentor") || combined.includes("guided") || combined.includes("coached")) score += 25; // Mentorship strongly strengthens resume
		if (combined.includes("ai") || combined.includes("llm") || combined.includes("speech") || combined.includes("real-time")) score += 20;
		if (combined.includes("built") || combined.includes("engineered") || combined.includes("shipped") || combined.includes("launched")) score += 15;

		// Category weighting
		if (entry.category === "work") score += 15;
		if (entry.category === "projects") score += 10;

		// Extra points if already has verified bullets
		if (entry.points && entry.points.length > 0) {
			score += entry.points.length * 10;
		}

		return score;
	};

	// Helper to insert or sort an entry in the priority list without disrupting order
	const insertWithPriority = (list: OutlineEntry[], newEntry: OutlineEntry): OutlineEntry[] => {
		const newScore = newEntry.priorityScore ?? computeExperiencePriority(newEntry);
		const entryWithScore = { ...newEntry, priorityScore: newScore };

		// If the list is empty, return with new item
		if (list.length === 0) return [entryWithScore];

		// Find the first index where existing entry has a strictly lower priority score
		const insertIdx = list.findIndex(
			(existing) => (existing.priorityScore ?? computeExperiencePriority(existing)) < newScore
		);

		if (insertIdx === -1) {
			// Append at the end if lower than all
			return [...list, entryWithScore];
		}

		const updated = [...list];
		updated.splice(insertIdx, 0, entryWithScore);
		return updated;
	};

	// Sort outline entries by priority
	const sortEntriesByPriority = (entries: OutlineEntry[]): OutlineEntry[] => {
		return [...entries].sort((a, b) => {
			const scoreA = a.priorityScore ?? computeExperiencePriority(a);
			const scoreB = b.priorityScore ?? computeExperiencePriority(b);
			return scoreB - scoreA;
		});
	};

	// Handlers for Step 2: Add Entry
	const handleAddWorkEntry = () => {
		const titleErr = getTextValidationError(workTitle, "Job title", 2, true);
		if (titleErr) {
			toast.error(titleErr);
			return;
		}
		const datesErr = getDatePeriodValidationError(workDates, false);
		if (datesErr) {
			toast.error(datesErr);
			return;
		}
		const newEntry: OutlineEntry = {
			id: `work_${Date.now()}`,
			category: "work",
			title: workTitle.trim(),
			organization: workCompany.trim() || undefined,
			dates: workDates.trim() || undefined,
		};
		pushOutlineSnapshot(outlineEntries);
		setOutlineEntries((prev) => insertWithPriority(prev, newEntry));
		setWorkTitle("");
		setWorkCompany("");
		setWorkDates("");
		toast.success("Work experience prioritized and added to outline!");
	};

	const handleAddProjectEntry = () => {
		const titleErr = getTextValidationError(projectTitle, "Project title", 2, true);
		if (titleErr) {
			toast.error(titleErr);
			return;
		}
		const datesErr = getDatePeriodValidationError(projectDates, false);
		if (datesErr) {
			toast.error(datesErr);
			return;
		}
		const newEntry: OutlineEntry = {
			id: `proj_${Date.now()}`,
			category: "projects",
			title: projectTitle.trim(),
			organization: projectTech.trim() || undefined,
			dates: projectDates.trim() || undefined,
		};
		pushOutlineSnapshot(outlineEntries);
		setOutlineEntries((prev) => insertWithPriority(prev, newEntry));
		setProjectTitle("");
		setProjectTech("");
		setProjectDates("");
		toast.success("Project prioritized and added to outline!");
	};

	const handleAddEducationEntry = () => {
		const degreeErr = getTextValidationError(eduDegree, "Degree or qualification", 2, true);
		if (degreeErr) {
			toast.error(degreeErr);
			return;
		}
		const datesErr = getDatePeriodValidationError(eduDates, false);
		if (datesErr) {
			toast.error(datesErr);
			return;
		}
		const newEntry: OutlineEntry = {
			id: `edu_${Date.now()}`,
			category: "education",
			title: eduDegree.trim(),
			organization: eduSchool.trim() || undefined,
			dates: eduDates.trim() || undefined,
		};
		pushOutlineSnapshot(outlineEntries);
		setOutlineEntries((prev) => [...prev, newEntry]);
		setEduDegree("");
		setEduSchool("");
		setEduDates("");
		toast.success("Education added to outline!");
	};

	const handleAddVolunteerEntry = () => {
		const roleErr = getTextValidationError(volRole, "Role or activity", 2, true);
		if (roleErr) {
			toast.error(roleErr);
			return;
		}
		const datesErr = getDatePeriodValidationError(volDates, false);
		if (datesErr) {
			toast.error(datesErr);
			return;
		}
		const newEntry: OutlineEntry = {
			id: `vol_${Date.now()}`,
			category: "volunteer",
			title: volRole.trim(),
			organization: volOrg.trim() || undefined,
			dates: volDates.trim() || undefined,
		};
		pushOutlineSnapshot(outlineEntries);
		setOutlineEntries((prev) => insertWithPriority(prev, newEntry));
		setVolRole("");
		setVolOrg("");
		setVolDates("");
		toast.success("Activity prioritized and added to outline!");
	};

	const handleRemoveEntry = (id: string) => {
		pushOutlineSnapshot(outlineEntries);
		setOutlineEntries((prev) => prev.filter((item) => item.id !== id));
		toast.info("Experience removed");
	};

	const handleUpdateEntry = (id: string, updates: Partial<OutlineEntry>) => {
		pushOutlineSnapshot(outlineEntries);
		setOutlineEntries((prev) =>
			prev.map((item) => (item.id === id ? { ...item, ...updates } : item))
		);
	};

	const handleSaveQuickAddSection = (startStoryInterview: boolean = true) => {
		const titleLabel =
			quickAddCategory === "work"
				? "Job title"
				: quickAddCategory === "projects"
					? "Project title"
					: quickAddCategory === "education"
						? "Degree or qualification"
						: "Role or activity";
		const titleErr = getCharacterOnlyValidationError(quickAddTitle, titleLabel, 2, true) || getTextValidationError(quickAddTitle, titleLabel, 2, true);
		if (titleErr) {
			toast.error(titleErr);
			return;
		}

		if (quickAddOrg.trim()) {
			const orgErr = getCharacterOnlyValidationError(quickAddOrg, "Organization / School", 2, false);
			if (orgErr) {
				toast.error(orgErr);
				return;
			}
		}

		const datesErr = getDatePeriodValidationError(quickAddDates, false);
		if (datesErr) {
			toast.error(datesErr);
			return;
		}

		const newEntry: OutlineEntry = {
			id: `entry_${quickAddCategory}_${Date.now()}`,
			category: quickAddCategory,
			title: quickAddTitle.trim(),
			organization: quickAddOrg.trim() || undefined,
			dates: quickAddDates.trim() || undefined,
			description: quickAddDescription.trim() || undefined,
			points: [],
		};

		setOutlineEntries((prev) => insertWithPriority(prev, newEntry));
		setQuickAddSectionModalOpen(false);
		setQuickAddTitle("");
		setQuickAddOrg("");
		setQuickAddDates("");
		setQuickAddDescription("");

		if (startStoryInterview) {
			setInterviewActiveEntryId(newEntry.id);
			setSelectedExperienceId(newEntry.id);
			setStoriesViewMode("interview");
			toast.success(`Added ${newEntry.title}! Zoe is ready for your story.`);
		} else {
			toast.success(`Added ${newEntry.title} to your outline.`);
		}
	};

	const handleAddManualExperience = () => {
		if (!newManualTitle.trim()) {
			toast.error("Please provide a title");
			return;
		}
		const newEntry: OutlineEntry = {
			id: `entry_manual_${Date.now()}`,
			category: newManualCategory,
			title: newManualTitle.trim(),
			organization: newManualOrg.trim() || undefined,
			description: newManualDesc.trim() || undefined,
			dates: "Recent",
		};
		// Zoe decides where it belongs in the priority order without disrupting existing order
		setOutlineEntries((prev) => insertWithPriority(prev, newEntry));
		setNewManualTitle("");
		setNewManualOrg("");
		setNewManualDesc("");
		setIsAddingManual(false);
		toast.success("Experience placed in priority order!");
	};

	const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

	const createRemoteDraftResume = async (resumePayload: ResumeData): Promise<string | null> => {
		const resumeName = targetRole ? `${targetRole} Resume` : fullName ? `${fullName}'s Resume` : "My Resume";
		const created = await api.createRemoteResume({
			name: resumeName,
			slug: `${slugify(resumeName)}-${Date.now().toString(36)}`,
			withSampleData: false,
			data: resumePayload,
		});

		if (created?.id && UUID_REGEX.test(created.id)) {
			setCreatedResumeId(created.id);
			try {
				const rawDraft = localStorage.getItem("resume_buddy_guided_story_draft");
				const parsedDraft = rawDraft ? JSON.parse(rawDraft) : {};
				localStorage.setItem(
					"resume_buddy_guided_story_draft",
					JSON.stringify({
						...parsedDraft,
						targetRole,
						fullName,
						contactEmail,
						contactPhone,
						contactLocation,
						contactLinks,
						skillsList,
						selectedTemplate,
						createdResumeId: created.id,
						updatedAt: new Date().toISOString(),
					})
				);
			} catch { }
			if (search?.resumeId && search.resumeId !== created.id) {
				void navigate({
					to: "/dashboard/resumes/guided-story" as any,
					search: { step: "plan", resumeId: created.id } as any,
					replace: true,
				});
			}
			return created.id;
		}
		return null;
	};

	const ensureBackendResumeId = async (resumePayloadOverride?: ResumeData): Promise<string | null> => {
		const candidate = createdResumeId || search?.resumeId;
		if (candidate && UUID_REGEX.test(candidate)) {
			return candidate;
		}
		return createRemoteDraftResume(resumePayloadOverride || buildResumeDataFromState());
	};

	const syncResumeAndResolveId = async (resumePayload: ResumeData): Promise<string | null> => {
		const activeId = await ensureBackendResumeId(resumePayload);
		if (!activeId) return null;

		const updateRes = await api.updateResume(activeId, { data: resumePayload });
		if (updateRes?.notFound) {
			// Resume ID does not belong to current user or no longer exists in DB — recreate and return the new ID
			return createRemoteDraftResume(resumePayload);
		}
		return activeId;
	};

	const handleGenerateSummaryWithAI = async (options?: {
		entriesOverride?: OutlineEntry[];
		silent?: boolean;
	}) => {
		if (isGeneratingSummary) return;
		setIsGeneratingSummary(true);
		const silent = Boolean(options?.silent);
		const toastId = silent ? undefined : toast.loading("Zoe is generating summary...");

		try {
			// Sync latest resume content so /api/openapi/ai/auto-summary reads up-to-date data from DB
			const resumePayload = buildResumeDataFromState(options?.entriesOverride || outlineEntries);
			const activeId = await syncResumeAndResolveId(resumePayload);
			if (!activeId) {
				if (!silent) {
					toast.error("Could not obtain a valid resume ID from backend.", { id: toastId });
				}
				return;
			}

			const response = await api.generateAutoResumeSummary(activeId);
			const cleanSummary = String(response?.summary || "")
				.replace(/<[^>]*>/g, " ")
				.replace(/\s+/g, " ")
				.trim();

			if (!cleanSummary) {
				if (!silent) {
					toast.error("Backend AI did not return a summary.", { id: toastId });
				}
				return;
			}

			setProfessionalSummary(cleanSummary);
			setHasUserEditedSummary(false);
			if (response?.profile_type === "fresher" || response?.profile_type === "experienced") {
				setSummaryProfileType(response.profile_type);
			}

			mixpanelService.track("Auto Summary Generated", {
				resume_id: activeId,
				profile_type: response?.profile_type || "unknown",
				silent,
				success: true,
			});

			if (!silent) {
				toast.success("Summary generated from backend AI!", {
					id: toastId,
					description: response?.profile_type
						? `Profile detected: ${response.profile_type}`
						: undefined,
				});
			} else {
				toast.success("Zoe automatically generated your resume summary!");
			}
		} catch (err: any) {
			console.warn("Backend auto-summary generation failed:", err);
			mixpanelService.track("Auto Summary Generated", {
				silent,
				success: false,
				error: err?.message || "unknown",
			});
			if (!silent) {
				toast.error(err?.message || "Failed to generate summary from backend AI.", { id: toastId });
			}
		} finally {
			setIsGeneratingSummary(false);
		}
	};

	// Automatically generate summary when user opens Summary or Review & Export while summary is empty
	useEffect(() => {
		if (isHydratingRef.current || isGeneratingSummary) return;
		if (professionalSummary.trim() || hasUserEditedSummary) return;

		const isViewingSummaryOrExport =
			(activeTab === "details" && detailsSubTab === "summary") || activeTab === "export";
		if (!isViewingSummaryOrExport) return;

		const hasResumeContext =
			outlineEntries.length > 0 || Boolean(targetRole.trim()) || skillsList.length > 0;
		if (!hasResumeContext) return;

		const contextKey = `${createdResumeId || "draft"}:${activeTab}:${detailsSubTab}:${outlineEntries.length}:${targetRole}:${skillsList.length}`;
		if (autoSummaryAttemptedKeyRef.current === contextKey) return;
		autoSummaryAttemptedKeyRef.current = contextKey;

		void handleGenerateSummaryWithAI({ silent: true });
	}, [
		activeTab,
		detailsSubTab,
		professionalSummary,
		hasUserEditedSummary,
		isGeneratingSummary,
		outlineEntries.length,
		targetRole,
		skillsList.length,
		createdResumeId,
	]);

	const handleFinalReviewWithAI = async () => {
		if (isRunningFinalReview) return;

		const attemptKey = createdResumeId || search?.resumeId || "guided-draft";
		const currentAttempts = readDailyReviewAttempts(attemptKey);
		if (currentAttempts !== reviewAttempts) {
			setReviewAttempts(currentAttempts);
		}

		if (currentAttempts >= MAX_FINAL_REVIEW_ATTEMPTS) {
			toast.error("🚫 Review limit reached. Resets at 12 AM.");
			return;
		}

		// Ensure the live resume preview is visible so the user sees the scanning overlay
		if (hideResumePreview) {
			setHideResumePreview(false);
		}

		setIsRunningFinalReview(true);
		mixpanelService.track("Final Review Triggered", {
			resume_id: attemptKey,
			source: "guided_story",
		});
		const toastId = toast.loading("AI is reviewing your resume...", {
			description: "Looking for improvements in layout, spacing, and content.",
		});

		try {
			const resumePayload = buildResumeDataFromState();
			const activeId = await syncResumeAndResolveId(resumePayload);
			if (!activeId) {
				toast.error("Could not obtain a valid resume ID from backend.", { id: toastId });
				return;
			}

			const nextAttempts = Math.min(MAX_FINAL_REVIEW_ATTEMPTS, currentAttempts + 1);
			setReviewAttempts(nextAttempts);
			saveDailyReviewAttempts(attemptKey, nextAttempts);
			if (activeId !== attemptKey) {
				saveDailyReviewAttempts(activeId, nextAttempts);
			}

			const response = await api.generateAIContent({
				resume_id: activeId,
				type: "FinalReview",
				value: "string",
			});

			const reviewRaw = response?.FinalReview ?? Object.values(response || {})[0];
			if (!reviewRaw) {
				throw new Error("No review result received from backend AI.");
			}

			let parsedRaw: any = reviewRaw;
			if (typeof reviewRaw === "string") {
				const cleanedJson = reviewRaw
					.replace(/^```(?:json)?\s*/i, "")
					.replace(/\s*```$/i, "")
					.trim();
				parsedRaw = JSON.parse(cleanedJson);
			}

			if (!parsedRaw || typeof parsedRaw !== "object") {
				throw new Error("Invalid review format received from backend AI.");
			}

			const normalized: FinalReviewResult = {
				overall_score: Number(parsedRaw.overall_score ?? 0),
				critical: Array.isArray(parsedRaw.critical) ? parsedRaw.critical : [],
				important: Array.isArray(parsedRaw.important) ? parsedRaw.important : [],
				suggestions: Array.isArray(parsedRaw.suggestions) ? parsedRaw.suggestions : [],
				strengths: Array.isArray(parsedRaw.strengths) ? parsedRaw.strengths : [],
				detailed_checks: parsedRaw.detailed_checks || {
					photo_verdict: "",
					link_status: "",
					grammar_tense: "",
				},
				final_verdict: parsedRaw.final_verdict || "NEEDS_MINOR_FIXES",
			};

			setFinalReviewResult(normalized);
			setShowFinalReviewDrawer(true);
			mixpanelService.track("Final Review Completed", {
				resume_id: activeId,
				overall_score: normalized.overall_score,
				final_verdict: normalized.final_verdict,
				critical_count: normalized.critical.length,
				important_count: normalized.important.length,
				suggestions_count: normalized.suggestions.length,
				success: true,
				source: "guided_story",
			});
			toast.success("Final Review complete!", {
				id: toastId,
				description: `Overall Score: ${normalized.overall_score}/100`,
			});
		} catch (err: any) {
			console.warn("Final Review API failed:", err);
			mixpanelService.track("Final Review Completed", {
				resume_id: attemptKey,
				success: false,
				error: err?.message || "unknown",
				source: "guided_story",
			});
			toast.error(err?.message || "Final Review failed. Please try again.", { id: toastId });
		} finally {
			setIsRunningFinalReview(false);
		}
	};

	// Build complete ResumeData from current Guided Story state
	const buildResumeDataFromState = (
		entriesOverride: OutlineEntry[] = outlineEntries,
		templateOverride: string = selectedTemplate,
		baseData?: ResumeData
	): ResumeData => {
		const base = baseData || defaultResumeData;
		const workList = entriesOverride.filter((e) => e.category === "work");
		const projList = entriesOverride.filter((e) => e.category === "projects");
		const eduList = entriesOverride.filter((e) => e.category === "education");
		const volList = entriesOverride.filter((e) => e.category === "volunteer");

		const toHtml = (entry: OutlineEntry) => {
			if (entry.points && entry.points.length > 0) {
				return `<ul>${entry.points.map((p) => `<li>${p}</li>`).join("")}</ul>`;
			}
			return entry.description ? `<p>${entry.description}</p>` : "";
		};

		const parsedLinkUrls = contactLinks
			.split(/[\n,]+/)
			.map((l: string) => l.trim())
			.filter(Boolean);

		const profileItems = parsedLinkUrls.map((rawUrl: string) => {
			const normalizedUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
			const lower = rawUrl.toLowerCase();
			let network = "Website";
			if (lower.includes("linkedin")) network = "LinkedIn";
			else if (lower.includes("github")) network = "GitHub";
			else if (lower.includes("twitter") || lower.includes("x.com")) network = "Twitter";
			return {
				id: crypto.randomUUID(),
				hidden: false,
				icon: "",
				network,
				username: rawUrl,
				website: { url: normalizedUrl, label: rawUrl },
			};
		});

		const tmplKey = (templateOverride || "azurill").toLowerCase();
		const templateMeta = (templates as any)[tmplKey];
		const isNoSidebar = templateMeta ? templateMeta.sidebarPosition === "none" : false;
		const sidebarSections = ["skills", "certifications", "awards", "languages", "interests", "publications"];
		const existingPages = base.metadata?.layout?.pages || defaultResumeData.metadata.layout.pages;
		const allSecs = [...new Set(existingPages.flatMap((p: any) => [...(p.main || []), ...(p.sidebar || [])]))];
		const updatedPages = existingPages.map((page: any, idx: number) =>
			idx === 0
				? {
					...page,
					fullWidth: isNoSidebar,
					main: isNoSidebar ? allSecs : allSecs.filter((s: string) => !sidebarSections.includes(s)),
					sidebar: isNoSidebar ? [] : allSecs.filter((s: string) => sidebarSections.includes(s)),
				}
				: { ...page, fullWidth: isNoSidebar, main: [], sidebar: [] }
		);

		return {
			...base,
			basics: {
				...base.basics,
				name: fullName || "",
				headline: targetRole || "",
				email: contactEmail || "",
				phone: contactPhone || "",
				location: contactLocation || "",
				website: profileItems[0]?.website || { url: contactLinks || "", label: "" },
			},
			summary: {
				...base.summary,
				hidden: false,
				content: professionalSummary ? `<p>${professionalSummary}</p>` : "",
			},
			sections: {
				...base.sections,
				profiles: {
					...(base.sections?.profiles || defaultResumeData.sections.profiles),
					hidden: false,
					items: profileItems,
				},
				experience: {
					title: "Experience",
					columns: 1,
					hidden: false,
					items: workList.map((w) => ({
						id: w.id,
						hidden: false,
						company: w.organization || "",
						position: w.title,
						location: "",
						period: w.dates || "",
						website: { url: "", label: "" },
						description: toHtml(w),
					})),
				},
				projects: {
					title: "Projects",
					columns: 1,
					hidden: false,
					items: projList.map((p) => ({
						id: p.id,
						hidden: false,
						name: p.title,
						role: p.organization || "",
						period: p.dates || "",
						website: { url: "", label: "" },
						description: toHtml(p),
					})),
				},
				education: {
					title: "Education",
					columns: 1,
					hidden: false,
					items: eduList.map((e) => ({
						id: e.id,
						hidden: false,
						school: e.organization || "",
						degree: e.title || "",
						area: "",
						grade: "",
						location: "",
						period: e.dates || "",
						website: { url: "", label: "" },
						description: toHtml(e),
						currentlyStudyingHere: false,
					})),
				},
				volunteer: {
					title: "Volunteering & Activities",
					columns: 1,
					hidden: false,
					items: volList.map((v) => ({
						id: v.id,
						hidden: false,
						organization: v.organization || v.title || "",
						position: v.title || "",
						location: "",
						period: v.dates || "",
						website: { url: "", label: "" },
						description: toHtml(v),
					})),
				},
				skills: {
					title: "Skills",
					columns: 1,
					hidden: false,
					items: skillsList.map((skill, idx) => ({
						id: `skill_${idx}`,
						hidden: false,
						icon: "",
						name: skill,
						proficiency: "",
						level: 0,
						keywords: [],
					})),
				},
			},
			metadata: {
				...base.metadata,
				template: tmplKey as any,
				layout: {
					...(base.metadata?.layout || defaultResumeData.metadata.layout),
					pages: updatedPages.length > 0 ? updatedPages : [{ fullWidth: isNoSidebar, main: allSecs, sidebar: [] }],
				},
			},
		};
	};

	const handleSaveProgress = async () => {
		try {
			localStorage.setItem(
				"resume_buddy_guided_story_draft",
				JSON.stringify({
					targetRole,
					fullName,
					contactEmail,
					contactPhone,
					contactLocation,
					contactLinks,
					skillsList,
					selectedTemplate,
					createdResumeId,
					updatedAt: new Date().toISOString(),
				})
			);
		} catch { }

		const resumePayload = buildResumeDataFromState();
		if (createdResumeId) {
			try {
				await syncResumeAndResolveId(resumePayload);
			} catch (err) {
				console.warn("Failed to update resume via API:", err);
			}
		} else {
			try {
				const resumeName = targetRole ? `${targetRole} Resume` : fullName ? `${fullName}'s Resume` : "My Resume";
				const created = await api.createResume({
					name: resumeName,
					slug: `${slugify(resumeName)}-${Date.now().toString(36)}`,
					withSampleData: false,
					data: resumePayload,
				});
				setCreatedResumeId(created.id);
				try {
					localStorage.setItem(
						"resume_buddy_last_worked",
						JSON.stringify({
							resumeId: created.id,
							resumeName,
							type: "guided-story",
							title: `Continue editing ${resumeName}`,
							path: "/dashboard/resumes/guided-story",
							search: { step: "plan", resumeId: created.id },
							updatedAt: new Date().toISOString(),
						})
					);
				} catch { }
			} catch (err) {
				console.warn("Failed to create resume via API:", err);
			}
		}
	};

	// Automatically persist changes to API/store whenever entries or details are modified
	useEffect(() => {
		if (!createdResumeId || isHydratingRef.current) return;
		const timer = setTimeout(() => {
			const resumePayload = buildResumeDataFromState();
			api.updateResume(createdResumeId, { data: resumePayload }).catch((err) => {
				console.warn("Auto-sync updateResume failed:", err);
			});
		}, 600);
		return () => clearTimeout(timer);
	}, [
		createdResumeId,
		outlineEntries,
		fullName,
		targetRole,
		contactEmail,
		contactPhone,
		contactLocation,
		contactLinks,
		skillsList,
		professionalSummary,
		selectedTemplate,
	]);

	// Save outline entries to localStorage
	useEffect(() => {
		try {
			localStorage.setItem("resume_buddy_outline_entries", JSON.stringify(outlineEntries));
		} catch { }
	}, [outlineEntries]);

	// Create or update resume when user clicks "See my plan →"
	const handleSeeMyPlan = async () => {
		// Include any un-submitted field currently in inputs
		let currentEntries = [...outlineEntries];
		if (workTitle.trim()) {
			currentEntries.push({
				id: `work_${Date.now()}`,
				category: "work",
				title: workTitle.trim(),
				organization: workCompany.trim() || undefined,
				dates: workDates.trim() || undefined,
			});
			setWorkTitle("");
			setWorkCompany("");
			setWorkDates("");
		}
		if (projectTitle.trim()) {
			currentEntries.push({
				id: `proj_${Date.now()}`,
				category: "projects",
				title: projectTitle.trim(),
				organization: projectTech.trim() || undefined,
				dates: projectDates.trim() || undefined,
			});
			setProjectTitle("");
			setProjectTech("");
			setProjectDates("");
		}
		if (eduDegree.trim()) {
			currentEntries.push({
				id: `edu_${Date.now()}`,
				category: "education",
				title: eduDegree.trim(),
				organization: eduSchool.trim() || undefined,
				dates: eduDates.trim() || undefined,
			});
			setEduDegree("");
			setEduSchool("");
			setEduDates("");
		}

		setOutlineEntries(currentEntries);

		mixpanelService.track("Guided Story Started", {
			target_role: targetRole || "",
			has_jd: Boolean(jobDescription.trim()),
			entry_mode: activeInputMode,
		});
		mixpanelService.track("Story Outline Generated", {
			work_count: currentEntries.filter((e) => e.category === "work").length,
			projects_count: currentEntries.filter((e) => e.category === "projects").length,
			education_count: currentEntries.filter((e) => e.category === "education").length,
			volunteer_count: currentEntries.filter((e) => e.category === "volunteer").length,
		});

		const workList = currentEntries.filter((e) => e.category === "work");
		const projList = currentEntries.filter((e) => e.category === "projects");
		const eduList = currentEntries.filter((e) => e.category === "education");
		const volList = currentEntries.filter((e) => e.category === "volunteer");

		// Helper to format points as HTML list for resume sections
		const toHtmlDescription = (points?: string[], desc?: string) => {
			const cleanPoints = (points || []).map((p) => p.trim()).filter(Boolean);
			if (cleanPoints.length > 0) {
				return `<ul>${cleanPoints.map((p) => `<li>${p}</li>`).join("")}</ul>`;
			}
			return desc ? (desc.startsWith("<") ? desc : `<p>${desc}</p>`) : "";
		};

		// Construct populated ResumeData strictly complying with Reactive Resume v4 schema
		const newResumeData: ResumeData = {
			...defaultResumeData,
			basics: {
				...defaultResumeData.basics,
				name: fullName || "",
				headline: targetRole || "",
				email: contactEmail || "",
				phone: contactPhone || "",
				location: contactLocation || "",
				website: { url: contactLinks || "", label: "" },
			},
			summary: {
				...defaultResumeData.summary,
				hidden: false,
				content: professionalSummary ? `<p>${professionalSummary}</p>` : "",
			},
			sections: {
				...defaultResumeData.sections,
				experience: {
					title: "Experience",
					columns: 1,
					hidden: false,
					items: workList.map((w) => ({
						id: w.id,
						hidden: false,
						company: w.organization || w.title,
						position: w.title,
						location: "",
						period: w.dates || "",
						website: { url: "", label: "" },
						description: toHtmlDescription(w.points, w.description),
					})),
				},
				projects: {
					title: "Projects",
					columns: 1,
					hidden: false,
					items: projList.map((p) => ({
						id: p.id,
						hidden: false,
						name: p.title,
						role: p.organization || "",
						period: p.dates || "",
						website: { url: "", label: "" },
						description: toHtmlDescription(p.points, p.description),
					})),
				},
				education: {
					title: "Education",
					columns: 1,
					hidden: false,
					items: eduList.map((e) => ({
						id: e.id,
						hidden: false,
						school: e.organization || e.title,
						degree: e.title || "",
						area: "",
						grade: "",
						location: "",
						period: e.dates || "",
						website: { url: "", label: "" },
						description: e.description ? (e.description.startsWith("<") ? e.description : `<p>${e.description}</p>`) : "",
						currentlyStudyingHere: false,
					})),
				},
				skills: {
					title: "Skills",
					columns: 1,
					hidden: false,
					items: skillsList.map((skill, idx) => ({
						id: `skill_${idx}`,
						hidden: false,
						icon: "",
						name: skill,
						proficiency: "",
						description: "",
						level: 0,
						keywords: [],
					})),
				},
				volunteer: {
					title: "Volunteering & Activities",
					columns: 1,
					hidden: false,
					items: volList.map((v) => ({
						id: v.id,
						hidden: false,
						organization: v.organization || v.title,
						position: v.title || "",
						location: "",
						period: v.dates || "",
						website: { url: "", label: "" },
						description: toHtmlDescription(v.points, v.description),
					})),
				},
			},
		};

		const resumeName = targetRole ? `${targetRole} Resume` : fullName ? `${fullName}'s Resume` : "My Resume";
		let activeId = createdResumeId;
		if (activeId) {
			await api.updateResume(activeId, { data: newResumeData });
		} else {
			const created = await api.createResume({
				name: resumeName,
				slug: `${slugify(resumeName)}-${Date.now().toString(36)}`,
				withSampleData: false,
				data: newResumeData,
			});
			activeId = created.id;
			setCreatedResumeId(created.id);
		}

		// Initialize stories for Achievement Studio
		const initialStories: StoryItem[] = workList.map((w, idx) => ({
			id: `story_${idx}`,
			companyOrProject: w.organization ? `${w.title} at ${w.organization}` : w.title,
			type: "work",
			role: w.title,
			contribution: w.description || `Work as ${w.title}`,
			problem: "",
			approach: "",
			evidenceResult: "",
			finalBullets: w.points && w.points.length > 0
				? w.points
				: (w.description ? [w.description] : []),
			status: "approved",
		}));

		setStories(initialStories);
		setActiveProjectName(workList[0]?.organization || targetRole || "");
		setActiveContribution(workList[0]?.title || "");

		// Save state payload and update last worked
		try {
			localStorage.setItem(
				"resume_buddy_guided_story_draft",
				JSON.stringify({
					targetRole,
					fullName,
					contactEmail,
					contactPhone,
					contactLocation,
					contactLinks,
					skillsList,
					stories: initialStories,
					selectedTemplate,
					createdResumeId: activeId,
					updatedAt: new Date().toISOString(),
				})
			);
			localStorage.setItem(
				"resume_buddy_last_worked",
				JSON.stringify({
					resumeId: activeId,
					resumeName: targetRole ? `${targetRole} Resume` : "My Resume",
					type: "guided-story",
					title: `Continue editing ${targetRole ? `${targetRole} Resume` : "resume"}`,
					path: "/dashboard/resumes/guided-story",
					search: { step: "plan", resumeId: activeId },
					updatedAt: new Date().toISOString(),
				})
			);
		} catch { }

		setWizardStep("plan");
		setActiveTab("plan");
		toast.success("Your plan is ready!");
		navigate({
			to: "/dashboard/resumes/guided-story",
			search: { step: "plan", resumeId: activeId },
		});
	};

	// Start with these experiences: transition straight into Achievement Studio
	const handleStartWithTheseExperiences = () => {
		handleSeeMyPlan();
		if (outlineEntries.length > 0) {
			setSelectedExperienceId(outlineEntries[0].id);
		}
		setActiveTab("stories");
		toast.success("Experiences confirmed! Let's craft your achievement statements.");
	};

	// Plan Items for Step 3
	const planItems: PlanItem[] = [
		{
			id: "target_role",
			title: "Target Role & Profile",
			description: targetRole || "Frontend Developer",
			status: targetRole ? "Completed" : "In progress",
			tab: "details",
		},
		{
			id: "experience",
			title: "Work Experience & Stories",
			description: `${outlineEntries.filter((e) => e.category === "work").length} role(s) outlined`,
			status: outlineEntries.filter((e) => e.category === "work").length > 0 ? "Completed" : "In progress",
			tab: "stories",
		},
		{
			id: "projects",
			title: "Projects & Technical Evidence",
			description: `${outlineEntries.filter((e) => e.category === "projects").length} project(s) outlined`,
			status: outlineEntries.filter((e) => e.category === "projects").length > 0 ? "Completed" : "Not started",
			tab: "stories",
		},
		{
			id: "education",
			title: "Education & Qualifications",
			description: `${outlineEntries.filter((e) => e.category === "education").length} education entry added`,
			status: outlineEntries.filter((e) => e.category === "education").length > 0 ? "Completed" : "Not started",
			tab: "details",
		},
	];

	const handleWorkOnPlanItem = (itemId: string) => {
		if (itemId === "target_role") {
			setActiveTab("details");
			toast.info("Update your target role and full name here.");
		} else if (itemId === "experience") {
			setStoryCategoryFilter("work");
			const firstWork = outlineEntries.find((e) => e.category === "work");
			if (firstWork) {
				setSelectedExperienceId(firstWork.id);
			} else {
				// If no work entry exists yet, add a starter one
				const newEntry: OutlineEntry = {
					id: `work_${Date.now()}`,
					category: "work",
					title: targetRole ? `Software Engineer (${targetRole})` : "Software Engineer",
					organization: "Tech Company",
					dates: "2023 – Present",
					description: "Working on modern web applications and features",
					points: [],
				};
				setOutlineEntries((prev) => [...prev, newEntry]);
				setSelectedExperienceId(newEntry.id);
			}
			setActiveTab("stories");
			toast.success("Ready to explore your work experience and achievements.");
		} else if (itemId === "projects") {
			setStoryCategoryFilter("projects");
			const firstProject = outlineEntries.find((e) => e.category === "projects");
			if (firstProject) {
				setSelectedExperienceId(firstProject.id);
			} else {
				// If no project entry exists yet, add a starter one
				const newProj: OutlineEntry = {
					id: `proj_${Date.now()}`,
					category: "projects",
					title: "AI Resume Builder & Web Application",
					organization: "React, TypeScript, Vite, Tailwind CSS",
					dates: "2024",
					description: "Interactive real-time resume editor with AI guidance",
					points: [],
				};
				setOutlineEntries((prev) => [...prev, newProj]);
				setSelectedExperienceId(newProj.id);
			}
			setActiveTab("stories");
			toast.success("Ready to explore your technical projects.");
		} else if (itemId === "education") {
			setActiveTab("details");
			toast.info("Manage your education degrees and qualifications below.");
		}
	};

	// Generate focused, contextual questions tailored strictly to the user's role and experience level
	const getFocusedQuestionsForExperience = (entry: OutlineEntry) => {
		const level = detectExperienceLevel(entry.title, targetRole, entry.description);
		const lowerTitle = entry.title.toLowerCase();
		const lowerDesc = (entry.description || "").toLowerCase();
		const org = entry.organization ? ` at ${entry.organization}` : "";

		// Explicit Mentoring / Teaching roles (ONLY for actual tutor/instructor/mentor roles, NEVER inferred from "junior" title!)
		const isExplicitMentorRole =
			/\b(mentor|mentoring|teaching assistant|tutor|tutored|instructor|trainer|coach)\b/i.test(entry.title) &&
			!/\b(junior developer|intern developer|software engineer|frontend|backend)\b/i.test(entry.title);

		if (isExplicitMentorRole) {
			if (level === "junior") {
				return [
					{
						question: `What concepts or skills did you help peers and students learn in ${entry.title}?`,
						placeholder: "e.g. Assisted peer learners with coding fundamentals, JavaScript concepts, and debugging coursework...",
						hint: "Topics taught, study sessions conducted, or learning hurdles you helped overcome.",
						stepLabel: "Your contribution",
					},
					{
						question: `What was the outcome or progress achieved by the students or peers you assisted?`,
						placeholder: "e.g. Guided 15 students to successfully complete their web development capstone projects...",
						hint: "Student completions, progress milestones, or feedback received.",
						stepLabel: "Results & evidence",
					},
				];
			}
			return [
				{
					question: `What key technical practices, tools, or workflows did you coach or mentor others on as ${entry.title}?`,
					placeholder: "e.g. Mentored 3 engineers in clean code and system design, ran pair-programming sessions, and elevated PR review standards...",
					hint: "Mentorship focus, engineering practices introduced, code review standards, or onboarding.",
					stepLabel: "Your contribution",
				},
				{
					question: `What was the outcome of your mentoring for the team's velocity and independence?`,
					placeholder: "e.g. Enabled 3 junior developers to ship production features independently within their first sprint...",
					hint: "Confidence, velocity improvements, PR turnaround, or quality benchmarks.",
					stepLabel: "Results & evidence",
				},
			];
		}

		// Projects
		if (entry.category === "projects") {
			if (level === "junior") {
				return [
					{
						question: `What specific parts of ${entry.title} did you personally build, and what technologies did you use?`,
						placeholder: "e.g. Built responsive UI components with React and TailwindCSS, managed component state, and connected to REST APIs...",
						hint: "Specific components you coded, libraries used, and how you structured the project.",
						stepLabel: "Your implementation",
					},
					{
						question: `What was a challenging technical problem or bug you solved while building ${entry.title}?`,
						placeholder: "e.g. Handled async API errors and race conditions, debugged using browser dev tools, and implemented clean error boundaries...",
						hint: "A real technical hurdle you solved, debugging technique, or new skill you learned.",
						stepLabel: "Problem solving & learning",
					},
					{
						question: `What was the final outcome or user feedback for ${entry.title}?`,
						placeholder: "e.g. Deployed live with 100+ active users, zero downtime, and fast sub-second page loads...",
						hint: "Deployment, live demo, user feedback, or performance benchmarks.",
						stepLabel: "Results & evidence",
					},
				];
			}

			if (level === "senior" || level === "lead") {
				return [
					{
						question: `What was the architectural scope and design pattern you chose for ${entry.title}?`,
						placeholder: "e.g. Designed distributed microservices with Go and gRPC, structured event-driven messaging, and set up Dockerized CI/CD...",
						hint: "Architecture patterns, system requirements, scalability choices, and modular design.",
						stepLabel: "Architecture & scope",
					},
					{
						question: `What performance, scaling, or reliability benchmark did ${entry.title} achieve?`,
						placeholder: "e.g. Processed 5,000 requests/sec with p99 latency under 80ms, maintaining 99.9% uptime...",
						hint: "Scalability benchmarks, latency reduction, throughput, or production metrics.",
						stepLabel: "Performance & scale",
					},
				];
			}

			// Mid-level projects
			return [
				{
					question: `What key modules and functionality did you build for ${entry.title}?`,
					placeholder: "e.g. Built responsive UI components, integrated APIs, and handled real-time state management...",
					hint: "Key modules you owned, stack used, and core technical contributions.",
					stepLabel: "The work & challenge",
				},
				{
					question: `What was the measured performance or user outcome of ${entry.title}?`,
					placeholder: "e.g. Improved page load time by 35% and supported 5,000+ active monthly users...",
					hint: "Performance metrics, reliability, user adoption, or benchmarks.",
					stepLabel: "Results & evidence",
				},
			];
		}

		// Work / Internships
		if (entry.category === "work") {
			if (level === "junior") {
				return [
					{
						question: `What specific features, user stories, or tasks were you assigned to build as ${entry.title}${org}?`,
						placeholder: "e.g. Developed responsive UI components, integrated backend REST endpoints, and fixed bug tickets in sprint cycles...",
						hint: "Assigned tasks, features you coded, and technologies you worked with daily.",
						stepLabel: "Your contribution",
					},
					{
						question: `What was a challenging bug or technical problem you solved, and what did you learn in this role?`,
						placeholder: "e.g. Debugged an asynchronous state update issue, incorporated code review feedback from seniors, and improved test coverage...",
						hint: "A specific technical blocker you resolved, testing methods, or new skills you gained.",
						stepLabel: "Problem solving & learning",
					},
					{
						question: `What was the outcome or impact of the work you delivered as ${entry.title}${org}?`,
						placeholder: "e.g. Successfully shipped 5 sprint deliverables to production on schedule with positive code review feedback...",
						hint: "Features shipped, test coverage improvements, bug fixes, or deliverables completed.",
						stepLabel: "Results & deliverables",
					},
				];
			}

			if (level === "senior" || level === "lead") {
				return [
					{
						question: `What technical architecture, system designs, or engineering standards did you lead as ${entry.title}${org}?`,
						placeholder: "e.g. Architected the event-driven microservices migration, set up CI/CD automation, and established code standards...",
						hint: "System design decisions, architecture, tech stack evaluation, and engineering roadmaps.",
						stepLabel: "Architecture & leadership",
					},
					{
						question: `How did you guide engineers, conduct code reviews, or collaborate across teams in this role?`,
						placeholder: "e.g. Mentored junior and mid-level engineers, instituted rigorous PR reviews, and partnered with product managers...",
						hint: "Mentorship, code review quality, cross-functional alignment, and unblocking team members.",
						stepLabel: "Team guidance & collaboration",
					},
					{
						question: `What measurable business outcomes or scaling milestones were achieved under your technical direction?`,
						placeholder: "e.g. Scaled platform to 500k+ active users, achieved 99.99% uptime, and lowered infrastructure latency by 35%...",
						hint: "Reliability benchmarks, latency reduction, user scale, efficiency, or cost optimization.",
						stepLabel: "Scale & business impact",
					},
				];
			}

			// Mid-level work
			return [
				{
					question: `What core features, services, or modules did you own and deliver as ${entry.title}${org}?`,
					placeholder: "e.g. Owned user onboarding flow, integrated third-party payment APIs, and built reusable service layers...",
					hint: "Features you owned end-to-end, architectural choices, and tech stack utilized.",
					stepLabel: "Your contribution & ownership",
				},
				{
					question: `What complex performance, integration, or reliability challenges did you solve in this role?`,
					placeholder: "e.g. Optimized database queries, reduced page load times by 40%, and refactored legacy components...",
					hint: "Performance optimization, edge-case handling, error handling, refactoring, or security.",
					stepLabel: "Challenges & optimization",
				},
				{
					question: `What was the measurable outcome or team impact of your contributions as ${entry.title}${org}?`,
					placeholder: "e.g. Decreased API response time by 30%, supported 10,000+ daily transactions, and improved release velocity...",
					hint: "Performance numbers, latency reduction, user satisfaction, or sprint efficiency.",
					stepLabel: "Results & evidence",
				},
			];
		}

		// Volunteer / Community Activities
		if (entry.category === "volunteer") {
			if (level === "junior") {
				return [
					{
						question: `What specific activities, workshops, or tasks did you participate in during ${entry.title}${org}?`,
						placeholder: "e.g. Assisted participants during coding sessions, organized event logistics, and contributed to community docs...",
						hint: "Specific activities you supported and hands-on contributions you made.",
						stepLabel: "Your participation",
					},
					{
						question: `What was the outcome or community impact of this initiative?`,
						placeholder: "e.g. Helped 40+ beginner students write their first programs and fostered an encouraging peer environment...",
						hint: "People assisted, event outcomes, or community feedback.",
						stepLabel: "Community impact",
					},
				];
			}

			if (level === "senior" || level === "lead") {
				return [
					{
						question: `What community initiatives, programs, or workshops did you organize and lead for ${entry.title}${org}?`,
						placeholder: "e.g. Founded a local developer meetup, organized monthly tech talks, and mentored aspiring engineers...",
						hint: "Initiatives founded or led, curriculum designed, or community partnerships formed.",
						stepLabel: "Leadership & initiatives",
					},
					{
						question: `What was the reach and measurable outcome of your community leadership?`,
						placeholder: "e.g. Grew community membership to 500+ participants and placed 15 graduates in tech apprenticeships...",
						hint: "Community growth, graduate placement, or strategic outcomes.",
						stepLabel: "Impact & reach",
					},
				];
			}

			return [
				{
					question: `What initiatives did you support during ${entry.title}${org}?`,
					placeholder: "e.g. Organized workshops, assisted members, and built community documentation...",
					hint: "Specific activities, workshops, and coaching you provided.",
					stepLabel: "Your contribution",
				},
				{
					question: `What impact did this activity have on the participants or community?`,
					placeholder: "e.g. Trained 50+ aspiring developers and fostered inclusive peer learning...",
					hint: "Attendance, participant outcomes, or community feedback.",
					stepLabel: "Results & evidence",
				},
			];
		}

		// Education
		return [
			{
				question: `What key projects, coursework, or achievements did you complete for ${entry.title}?`,
				placeholder: "e.g. Capstone software engineering project, data structures honors coursework...",
				hint: "Academic highlights, major projects, or notable awards.",
				stepLabel: "Academic highlights",
			},
			{
				question: `What practical skills or technical concepts did you master through your studies for ${entry.title}?`,
				placeholder: "e.g. Mastered object-oriented programming, relational databases, and collaborative Git workflows...",
				hint: "Programming languages, algorithms, database design, or team projects.",
				stepLabel: "Skills & practical learning",
			},
		];
	};

	const getFocusedQuestionForExperience = (entry: OutlineEntry) => {
		const questions = getFocusedQuestionsForExperience(entry);
		const currentIdx = activeExplorationQuestionIndex[entry.id] || 0;
		return questions[Math.min(currentIdx, questions.length - 1)];
	};

	// Handler when user submits their initial answer to the experience question:
	// Extracts key points / topics and transitions to the "Here's what I heard" checklist screen
	const handleInitialStorySubmit = async (entryId: string, answerText: string) => {
		// Stop microphone recording if still running
		if (isSpeakingAnswer) {
			setIsSpeakingAnswer(false);
			voiceAssistant.stop();
		}

		const trimmed = answerText.trim();
		if (!trimmed) return;

		setIsExtractingTopics(true);
		const targetEntry = outlineEntries.find((e) => e.id === entryId) || outlineEntries[0];
		const safeOrg =
			targetEntry?.organization && !/<[^>]+>/.test(targetEntry.organization) && targetEntry.organization.length <= 100
				? targetEntry.organization.trim()
				: undefined;
		const safeTitle = targetEntry?.title?.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() || targetRole || "Experience";

		try {
			// Extract distinct topics/items + story_id via backend /api/openapi/ai/story-to-bullet-points
			const { storyId, topics: extracted } = await extractTopicsFromStory(
				safeTitle,
				safeOrg,
				trimmed,
				mapCategoryToSectionType(targetEntry?.category)
			);

			if (!extracted || extracted.length === 0) {
				toast.error("No points were returned from the backend AI service.");
				return;
			}

			const topicItems = extracted.map((txt, idx) => ({
				id: `topic_${Date.now()}_${idx}`,
				text: txt,
				selected: true,
			}));

			setExtractedTopics(topicItems);
			setInterviewSyncError(null);
			setCurrentTopicQuestion("");

			// Store story_id & initial interview session state in localStorage + React state
			persistStoryInterviewSession({
				storyId,
				entryId: targetEntry?.id || entryId,
				interviewType: mapCategoryToSectionType(targetEntry?.category),
				roleTitle: safeTitle,
				companyName: safeOrg || "",
				startedAt: Date.now(),
				inputTokens: 0,
				outputTokens: 0,
				totalTokens: 0,
				extractedTopics: topicItems,
				drilldownTopicIndex: 0,
				currentTopicQuestion: "",
				currentTopicStatus: null,
				currentMissingArea: null,
				currentErrorMessage: null,
				conversations: {},
			});

			// Also update outlineEntry answers
			setExperienceAnswers((prev) => ({
				...prev,
				[entryId]: [...(prev[entryId] || []), trimmed],
			}));

			// Transition to checklist view mode
			setStoriesViewMode("checklist");
			setExperienceInputText("");

			const orgName = safeOrg || safeTitle || "your experience";
			speakText(`Here's what I heard. ${topicItems.length} things from ${orgName}. Each one can become a bullet.`);
		} catch (err) {
			console.warn("Failed to extract topics:", err);
			toast.error("Could not extract points from backend AI service. Please try again.");
		} finally {
			setIsExtractingTopics(false);
		}
	};

	// Skip ONLY the current question for the active experience without skipping the section or exiting
	const handleSkipInterviewQuestion = () => {
		const activeEntry = outlineEntries.find((e) => e.id === interviewActiveEntryId) || outlineEntries[0];
		if (!activeEntry) {
			setStoriesViewMode("overview");
			return;
		}

		setExperienceInputText("");
		const allQs = getFocusedQuestionsForExperience(activeEntry);
		const currentIdx = activeExplorationQuestionIndex[activeEntry.id] || 0;
		mixpanelService.track("Story Interview Question Skipped", {
			category: activeEntry.category,
			question_index: currentIdx,
		});

		if (currentIdx + 1 < allQs.length) {
			// Skip ONLY the current question and advance to the next question for this experience
			const nextIdx = currentIdx + 1;
			setActiveExplorationQuestionIndex((prev) => ({
				...prev,
				[activeEntry.id]: nextIdx,
			}));
			const nextQ = allQs[nextIdx];
			if (nextQ?.question) {
				speakText(nextQ.question);
			}
			toast.info(`Skipped question (${currentIdx + 1} of ${allQs.length}). Next: ${nextQ.stepLabel}`);
		} else {
			// If on the last question of this experience, advance to next experience in the outline
			const currentEntryIdx = outlineEntries.findIndex((e) => e.id === activeEntry.id);
			const nextEntry = outlineEntries[currentEntryIdx + 1];
			if (nextEntry) {
				setInterviewActiveEntryId(nextEntry.id);
				setSelectedExperienceId(nextEntry.id);
				const nextEntryQs = getFocusedQuestionsForExperience(nextEntry);
				if (nextEntryQs[0]?.question) {
					speakText(nextEntryQs[0].question);
				}
				toast.info(`Completed questions for ${activeEntry.title}. Moving to: ${nextEntry.title}`);
			} else {
				// All experiences and questions completed
				setStoriesViewMode("overview");
				toast.info("All questions completed for your outline!");
			}
		}
	};

	// Project completed bullet drafts onto outlineEntries + stories and clear localStorage session
	const projectBulletsToResume = (
		targetEntry: OutlineEntry,
		draftedBullets: string[],
		lastContribution: string
	) => {
		const cleanBullets = Array.from(
			new Set(draftedBullets.map((b) => String(b).trim()).filter(Boolean))
		);
		if (cleanBullets.length === 0) return;

		setOutlineEntries((prev) =>
			prev.map((e) => {
				if (e.id === targetEntry.id) {
					const existing = e.points || [];
					return {
						...e,
						points: Array.from(new Set([...existing, ...cleanBullets])),
					};
				}
				return e;
			})
		);

		setStories((prev) => {
			const title = targetEntry.title;
			const existingIndex = prev.findIndex(
				(s) => s.id === `story_${targetEntry.id}` || s.companyOrProject.toLowerCase().includes(title.toLowerCase())
			);
			if (existingIndex >= 0) {
				const existing = prev[existingIndex];
				const updatedList = [...prev];
				updatedList[existingIndex] = {
					...existing,
					finalBullets: Array.from(new Set([...existing.finalBullets, ...cleanBullets])),
				};
				return updatedList;
			}
			return [
				{
					id: `story_${targetEntry.id}`,
					companyOrProject: targetEntry.organization ? `${title} at ${targetEntry.organization}` : title,
					type: targetEntry.category === "projects" ? "project" : "work",
					role: title,
					contribution: lastContribution,
					problem: "",
					approach: "",
					evidenceResult: "",
					finalBullets: cleanBullets,
					status: "approved",
				},
				...prev,
			];
		});
	};

	// Sync all localStorage/state interview conversations via 3rd API & project resulting bullets onto the resume
	const finalizeAndSyncExperienceInterview = async (
		sessionSnapshot: StoryInterviewSessionState,
		targetEntry: OutlineEntry
	) => {
		const selectedIds = new Set(
			sessionSnapshot.extractedTopics.filter((t) => t.selected).map((t) => t.id)
		);
		const orderedConvs: StoredTopicConversation[] = [];
		for (const topic of sessionSnapshot.extractedTopics) {
			if (!selectedIds.has(topic.id)) continue;
			const conv = sessionSnapshot.conversations[topic.id];
			if (conv && conv.turns.length > 0) {
				orderedConvs.push(conv);
			}
		}
		if (orderedConvs.length === 0) {
			for (const conv of Object.values(sessionSnapshot.conversations)) {
				if (conv.turns.length > 0) orderedConvs.push(conv);
			}
		}

		if (orderedConvs.length === 0) {
			resetStoryInterviewState();
			toast.info("All points explored! Returning to overview.");
			return;
		}

		// Compute combined token usage across all extracted point conversations + session counters
		const allConvs = Object.values(sessionSnapshot.conversations || {});
		const sumByTopics = allConvs.reduce(
			(acc, conv) => ({
				input: acc.input + (conv.tokenUsage?.input_tokens || 0),
				output: acc.output + (conv.tokenUsage?.output_tokens || 0),
				total: acc.total + (conv.tokenUsage?.total_tokens || 0),
			}),
			{ input: 0, output: 0, total: 0 }
		);
		const combinedInputTokens = Math.max(sessionSnapshot.inputTokens || 0, sumByTopics.input);
		const combinedOutputTokens = Math.max(sessionSnapshot.outputTokens || 0, sumByTopics.output);
		const rawCombinedTotal = Math.max(sessionSnapshot.totalTokens || 0, sumByTopics.total);
		const combinedTotalTokens =
			rawCombinedTotal > 0 ? rawCombinedTotal : combinedInputTokens + combinedOutputTokens;

		const conversationsPayload: StoryInterviewConversationPayload[] = orderedConvs.map((c) => ({
			topic: c.topic,
			ready: c.ready,
			bullet_drafts: c.bullet_drafts || [],
			turns: c.turns,
		}));

		const allDraftedBullets = Array.from(
			new Set(
				conversationsPayload
					.flatMap((c) => c.bullet_drafts || [])
					.map((b) => String(b).trim())
					.filter(Boolean)
			)
		);

		const lastUserTurn = orderedConvs[orderedConvs.length - 1]?.turns.slice(-1)[0];
		const durationSeconds = Math.max(1, Math.round((Date.now() - (sessionSnapshot.startedAt || Date.now())) / 1000));

		setIsSyncingInterview(true);
		setInterviewSyncError(null);
		try {
			await syncStoryInterviewSession({
				story_id: sessionSnapshot.storyId,
				interview_type: sessionSnapshot.interviewType || "experience",
				role_title: sessionSnapshot.roleTitle || undefined,
				company_name: sessionSnapshot.companyName || undefined,
				interview_duration: durationSeconds,
				input_tokens: combinedInputTokens,
				output_tokens: combinedOutputTokens,
				total_tokens: combinedTotalTokens,
				conversations: conversationsPayload,
				...(allDraftedBullets.length > 0 ? { bullet_drafts: allDraftedBullets } : {}),
			});

			projectBulletsToResume(
				targetEntry,
				allDraftedBullets,
				lastUserTurn?.user_response || targetEntry.description || ""
			);

			const updatedEntriesForSummary =
				allDraftedBullets.length > 0
					? outlineEntries.map((e) =>
							e.id === targetEntry.id
								? { ...e, points: Array.from(new Set([...(e.points || []), ...allDraftedBullets])) }
								: e
						)
					: outlineEntries;

			// Reset all interview & token React states + localStorage back to 0 for next story
			resetStoryInterviewState();
			toast.success(
				allDraftedBullets.length > 0
					? `Added ${allDraftedBullets.length} refined bullet(s) to ${targetEntry.title}!`
					: "Interview synced successfully!"
			);

			// Automatically regenerate summary after every added story unless user manually edited it
			if (!hasUserEditedSummary) {
				void handleGenerateSummaryWithAI({
					entriesOverride: updatedEntriesForSummary,
					silent: true,
				});
			}
		} catch (err: any) {
			const msg = err?.message || "Failed to sync interview responses to backend.";
			console.warn("Story interview sync failed:", err);
			setInterviewSyncError(msg);
			toast.error(msg);
		} finally {
			setIsSyncingInterview(false);
		}
	};

	// Begin or resume follow-up interview for a specific extracted topic via 2nd API
	const beginFollowUpForTopic = async (
		topicIdx: number,
		selectedTopics: Array<{ id: string; text: string; selected: boolean }>,
		sessionSnapshot: StoryInterviewSessionState,
		targetEntry: OutlineEntry
	): Promise<void> => {
		if (topicIdx >= selectedTopics.length) {
			setIsLoadingTopicQuestion(false);
			await finalizeAndSyncExperienceInterview(sessionSnapshot, targetEntry);
			return;
		}

		const topic = selectedTopics[topicIdx];
		const existingConv = sessionSnapshot.conversations[topic.id];

		// If already marked valid & ready, skip forward automatically
		if (existingConv?.ready) {
			return beginFollowUpForTopic(topicIdx + 1, selectedTopics, sessionSnapshot, targetEntry);
		}

		setDrilldownTopicIndex(topicIdx);

		// If in-progress turns exist locally with an unanswered follow-up question, resume directly
		if (existingConv && existingConv.turns.length > 0) {
			const lastTurn = existingConv.turns[existingConv.turns.length - 1];
			if (lastTurn?.ai_question) {
				const updated: StoryInterviewSessionState = {
					...sessionSnapshot,
					drilldownTopicIndex: topicIdx,
					currentTopicQuestion: lastTurn.ai_question,
					currentTopicStatus: lastTurn.status || "needs_more_info",
					currentMissingArea: lastTurn.missing_area || null,
					currentErrorMessage: null,
				};
				persistStoryInterviewSession(updated);
				setCurrentTopicQuestion(lastTurn.ai_question);
				setIsLoadingTopicQuestion(false);
				speakText(lastTurn.ai_question);
				return;
			}
		}

		setIsLoadingTopicQuestion(true);
		setInterviewSyncError(null);

		try {
			const sectionType = sessionSnapshot.interviewType || mapCategoryToSectionType(targetEntry.category);
			const res = await conductStoryInterviewBySection(sectionType, {
				story_id: sessionSnapshot.storyId,
				topic: topic.text,
				title: sessionSnapshot.roleTitle,
				subtitle: sessionSnapshot.companyName,
				technologies:
					sectionType === "project"
						? sessionSnapshot.companyName || (skillsList.length > 0 ? skillsList.slice(0, 8).join(", ") : undefined)
						: undefined,
				conversation_history: [],
				latest_answer: topic.text,
			});

			const turnTokens = extractTurnTokenUsage(res.usage);
			const nextInputTokens = sessionSnapshot.inputTokens + turnTokens.input_tokens;
			const nextOutputTokens = sessionSnapshot.outputTokens + turnTokens.output_tokens;
			const nextTotalTokens = sessionSnapshot.totalTokens + turnTokens.total_tokens;
			const nextTopicTokenUsage = addTopicTokenUsage(existingConv?.tokenUsage, turnTokens);

			const isTopicDone = res.status === "valid" && res.ready === true;
			const turn1: StoryInterviewTurnPayload = {
				serial_no: 1,
				question_asked: null,
				user_response: topic.text,
				ai_question: isTopicDone ? null : (res.follow_up_question ?? null),
				status: res.status,
				missing_area: res.missing_area ?? null,
			};

			const apiHistory =
				Array.isArray(res.conversation_history) && res.conversation_history.length > 0
					? res.conversation_history.map((h) => ({ role: h.role, content: h.content }))
					: [
						{ role: "user" as const, content: topic.text },
						...(res.follow_up_question ? [{ role: "assistant" as const, content: res.follow_up_question }] : []),
					];

			if (isTopicDone) {
				const updatedSession: StoryInterviewSessionState = {
					...sessionSnapshot,
					inputTokens: nextInputTokens,
					outputTokens: nextOutputTokens,
					totalTokens: nextTotalTokens,
					drilldownTopicIndex: topicIdx,
					conversations: {
						...sessionSnapshot.conversations,
						[topic.id]: {
							topic: topic.text,
							ready: true,
							bullet_drafts: res.bullet_drafts || [],
							turns: [turn1],
							apiHistory,
							tokenUsage: nextTopicTokenUsage,
						},
					},
				};
				persistStoryInterviewSession(updatedSession);
				if (topicIdx + 1 < selectedTopics.length) {
					toast.success(`Point ${topicIdx + 1} is complete! Moving to next point.`);
				}
				return beginFollowUpForTopic(topicIdx + 1, selectedTopics, updatedSession, targetEntry);
			}

			// Needs more info or invalid_input
			const questionText =
				res.follow_up_question ||
				res.error_message ||
				`Tell us more about "${topic.text}" — what did you build and what was the impact?`;

			const keepTurns = res.status === "invalid_input" && !res.follow_up_question ? [] : [turn1];
			const keepApiHistory = res.status === "invalid_input" && !res.follow_up_question ? [] : apiHistory;

			const updatedSession: StoryInterviewSessionState = {
				...sessionSnapshot,
				inputTokens: nextInputTokens,
				outputTokens: nextOutputTokens,
				totalTokens: nextTotalTokens,
				drilldownTopicIndex: topicIdx,
				currentTopicQuestion: questionText,
				currentTopicStatus: res.status,
				currentMissingArea: res.missing_area ?? null,
				currentErrorMessage: res.error_message ?? null,
				conversations: {
					...sessionSnapshot.conversations,
					[topic.id]: {
						topic: topic.text,
						ready: false,
						bullet_drafts: res.bullet_drafts || [],
						turns: keepTurns,
						apiHistory: keepApiHistory,
						tokenUsage: nextTopicTokenUsage,
					},
				},
			};

			persistStoryInterviewSession(updatedSession);
			setCurrentTopicQuestion(questionText);
			setIsLoadingTopicQuestion(false);
			speakText(questionText);
		} catch (err: any) {
			console.warn("Failed to conduct experience story interview turn:", err);
			setIsLoadingTopicQuestion(false);
			toast.error(err?.message || "Could not fetch follow-up question from backend API.");
		}
	};

	// Skip ONLY the current topic in drilldown mode without resetting or skipping the section
	const handleSkipTopicDrilldown = async () => {
		const selected = extractedTopics.filter((t) => t.selected);
		const targetEntry = outlineEntries.find((e) => e.id === interviewActiveEntryId) || outlineEntries[0];
		const activeSession = storyInterviewSessionRef.current || storyInterviewSession;
		setExperienceInputText("");

		const nextIdx = drilldownTopicIndex + 1;
		if (nextIdx < selected.length && targetEntry && activeSession?.storyId) {
			toast.info(`Skipped point (${drilldownTopicIndex + 1} of ${selected.length}). Moving to: ${selected[nextIdx].text}`);
			await beginFollowUpForTopic(nextIdx, selected, activeSession, targetEntry);
		} else if (activeSession && Object.values(activeSession.conversations).some((c) => c.turns.length > 0) && targetEntry) {
			await finalizeAndSyncExperienceInterview(activeSession, targetEntry);
		} else {
			resetStoryInterviewState();
			toast.info("All points explored! Returning to overview.");
		}
	};

	// Start drilling down into each selected topic one by one
	const handleStartWithSelectedTopics = async () => {
		const selected = extractedTopics.filter((t) => t.selected);
		if (selected.length === 0) {
			toast.info("Please select at least one item to proceed.");
			return;
		}

		const targetEntry = outlineEntries.find((e) => e.id === interviewActiveEntryId) || outlineEntries[0];
		if (!targetEntry) return;

		if (!storyInterviewSession?.storyId) {
			toast.error("Missing story ID from extracted points. Please re-submit your story first.");
			return;
		}

		setExperienceInputText("");
		setDrilldownTopicIndex(0);
		setIsLoadingTopicQuestion(true);
		setStoriesViewMode("topic_drilldown");

		const syncedSession: StoryInterviewSessionState = {
			...storyInterviewSession,
			interviewType: storyInterviewSession.interviewType || mapCategoryToSectionType(targetEntry.category),
			extractedTopics,
			drilldownTopicIndex: 0,
			startedAt: storyInterviewSession.startedAt || Date.now(),
		};
		persistStoryInterviewSession(syncedSession);

		await beginFollowUpForTopic(0, selected, syncedSession, targetEntry);
	};

	// Submit user response for current topic turn via section interview API; keep asking until status === "valid" && ready === true
	const handleSaveTopicDrilldownAnswer = async (answerText: string) => {
		if (isSpeakingAnswer) {
			setIsSpeakingAnswer(false);
			voiceAssistant.stop();
		}

		const trimmed = answerText.trim();
		if (!trimmed) return;

		const targetEntry = outlineEntries.find((e) => e.id === interviewActiveEntryId) || outlineEntries[0];
		const selected = extractedTopics.filter((t) => t.selected);
		const currentTopic = selected[drilldownTopicIndex];

		if (!targetEntry || !currentTopic) return;

		const activeSession = storyInterviewSessionRef.current || storyInterviewSession;
		if (!activeSession?.storyId) {
			toast.error("Missing story ID. Please return and re-submit your story.");
			return;
		}

		setIsSubmittingAnswer(true);
		setInterviewSyncError(null);

		try {
			const existingConv = activeSession.conversations[currentTopic.id];
			const prevTurns = existingConv?.turns || [];
			const sectionType = activeSession.interviewType || mapCategoryToSectionType(targetEntry.category);

			const res = await conductStoryInterviewBySection(sectionType, {
				story_id: activeSession.storyId,
				topic: currentTopic.text,
				title: activeSession.roleTitle,
				subtitle: activeSession.companyName,
				technologies:
					sectionType === "project"
						? activeSession.companyName || (skillsList.length > 0 ? skillsList.slice(0, 8).join(", ") : undefined)
						: undefined,
				conversation_history: existingConv?.apiHistory || [],
				latest_answer: trimmed,
			});

			const turnTokens = extractTurnTokenUsage(res.usage);
			const nextInputTokens = activeSession.inputTokens + turnTokens.input_tokens;
			const nextOutputTokens = activeSession.outputTokens + turnTokens.output_tokens;
			const nextTotalTokens = activeSession.totalTokens + turnTokens.total_tokens;
			const nextTopicTokenUsage = addTopicTokenUsage(existingConv?.tokenUsage, turnTokens);

			const isTopicDone = res.status === "valid" && res.ready === true;
			const nextTurn: StoryInterviewTurnPayload = {
				serial_no: prevTurns.length + 1,
				question_asked: prevTurns.length === 0 ? null : (currentTopicQuestion || null),
				user_response: trimmed,
				ai_question: isTopicDone ? null : (res.follow_up_question ?? null),
				status: res.status,
				missing_area: res.missing_area ?? null,
			};

			const updatedApiHistory =
				Array.isArray(res.conversation_history) && res.conversation_history.length > 0
					? res.conversation_history.map((h) => ({ role: h.role, content: h.content }))
					: [
						...(existingConv?.apiHistory || []),
						{ role: "user" as const, content: trimmed },
						...(res.follow_up_question ? [{ role: "assistant" as const, content: res.follow_up_question }] : []),
					];

			const updatedConv: StoredTopicConversation = {
				topic: currentTopic.text,
				ready: isTopicDone,
				bullet_drafts: res.bullet_drafts || [],
				turns: [...prevTurns, nextTurn],
				apiHistory: updatedApiHistory,
				tokenUsage: nextTopicTokenUsage,
			};

			if (!isTopicDone) {
				// Status is "needs_more_info" or "invalid_input": stay on THIS point and ask the next follow-up question
				const nextQ =
					res.follow_up_question ||
					res.error_message ||
					currentTopicQuestion ||
					`Could you share more details on "${currentTopic.text}"?`;

				const nextSession: StoryInterviewSessionState = {
					...activeSession,
					inputTokens: nextInputTokens,
					outputTokens: nextOutputTokens,
					totalTokens: nextTotalTokens,
					currentTopicQuestion: nextQ,
					currentTopicStatus: res.status,
					currentMissingArea: res.missing_area ?? null,
					currentErrorMessage: res.error_message ?? null,
					conversations: {
						...activeSession.conversations,
						[currentTopic.id]: updatedConv,
					},
				};
				persistStoryInterviewSession(nextSession);
				setCurrentTopicQuestion(nextQ);
				setExperienceInputText("");
				setIsSubmittingAnswer(false);

				if (res.status === "invalid_input" && res.error_message) {
					toast.warning(res.error_message);
				}
				if (res.follow_up_question) {
					speakText(res.follow_up_question);
				}
				return;
			}

			// Status is "valid" and ready === true! Store conversation & move to next extracted point (or sync via 3rd API)
			const completedSession: StoryInterviewSessionState = {
				...activeSession,
				inputTokens: nextInputTokens,
				outputTokens: nextOutputTokens,
				totalTokens: nextTotalTokens,
				currentTopicQuestion: "",
				currentTopicStatus: "valid",
				currentMissingArea: null,
				currentErrorMessage: null,
				conversations: {
					...activeSession.conversations,
					[currentTopic.id]: updatedConv,
				},
			};
			persistStoryInterviewSession(completedSession);
			setExperienceInputText("");
			setIsSubmittingAnswer(false);

			const nextIdx = drilldownTopicIndex + 1;
			if (nextIdx < selected.length) {
				toast.success(`Point ${drilldownTopicIndex + 1} complete! Moving to next point.`);
			}
			await beginFollowUpForTopic(nextIdx, selected, completedSession, targetEntry);
		} catch (err: any) {
			console.warn("Story interview turn failed:", err);
			setIsSubmittingAnswer(false);
			toast.error(err?.message || "Failed to send answer to interview API. Please try again.");
		}
	};

	// Convert user answer into refined, bulleted experience points dynamically
	const handleSaveExperienceAnswer = async (entryId: string, answerText: string) => {
		const trimmed = answerText.trim();
		if (!trimmed) return;

		setIsSubmittingAnswer(true);

		const targetEntry = outlineEntries.find((e) => e.id === entryId);
		let newPoints: string[] = [];

		try {
			// Call backend AI API only; do not generate fallback answers when API call is not done
			const activeId = await ensureBackendResumeId();
			newPoints = await generateBulletsWithDeepSeek(
				targetEntry?.title || "Role",
				targetEntry?.organization,
				trimmed,
				targetEntry?.description || "",
				{
					resumeId: activeId,
					category: targetEntry?.category,
				}
			);
		} catch (err) {
			console.warn("Backend bullet generation failed:", err);
			newPoints = [];
		}

		if (newPoints.length === 0) {
			setIsSubmittingAnswer(false);
			toast.error("Bullet generation API is unavailable for this section. Answer was not generated.");
			return;
		}

		// Update outline entry dynamically (cap at at most 3-4 concise, non-repetitive points total per experience)
		const updatedOutlineEntries = outlineEntries.map((item) => {
			if (item.id === entryId) {
				const existingPoints = item.points || [];
				const existingAnswers = item.answers || [];
				// Deduplicate and filter out near-identical variations
				const combined = [...existingPoints, ...newPoints];
				const uniquePoints: string[] = [];
				for (const pt of combined) {
					const lower = pt.toLowerCase();
					const isDuplicate = uniquePoints.some((existing) => {
						const existingLower = existing.toLowerCase();
						return (
							existingLower === lower ||
							(existingLower.includes(lower.slice(0, 30)) && Math.abs(existing.length - pt.length) < 20)
						);
					});
					if (!isDuplicate) {
						uniquePoints.push(pt);
					}
				}
				// Strictly cap at max 3 polished points per experience
				const cappedPoints = uniquePoints.slice(0, 3);
				const mergedAnswers = [...existingAnswers, trimmed];
				return {
					...item,
					points: cappedPoints,
					answers: mergedAnswers,
				};
			}
			return item;
		});
		setOutlineEntries(updatedOutlineEntries);

		if (!hasUserEditedSummary) {
			void handleGenerateSummaryWithAI({
				entriesOverride: updatedOutlineEntries,
				silent: true,
			});
		}

		// Record in local answer state
		setExperienceAnswers((prev) => ({
			...prev,
			[entryId]: [...(prev[entryId] || []), trimmed],
		}));

		// Also update or add to stories for the Live Resume Document preview
		setStories((prev) => {
			const title = targetEntry?.title || "Key Experience";
			const existingIndex = prev.findIndex(
				(s) => s.id === `story_${entryId}` || s.companyOrProject.toLowerCase().includes(title.toLowerCase())
			);

			if (existingIndex >= 0) {
				const existing = prev[existingIndex];
				const updatedBullets = Array.from(new Set([...existing.finalBullets, ...newPoints]));
				const updatedList = [...prev];
				updatedList[existingIndex] = {
					...existing,
					finalBullets: updatedBullets,
					status: "approved",
				};
				return updatedList;
			} else {
				const newStoryItem: StoryItem = {
					id: `story_${entryId}`,
					companyOrProject: targetEntry?.organization ? `${title} at ${targetEntry.organization}` : title,
					type: targetEntry?.category === "projects" ? "project" : "work",
					role: targetEntry?.title || "Contributor",
					contribution: trimmed,
					problem: "",
					approach: "",
					evidenceResult: "",
					finalBullets: newPoints,
					status: "approved",
				};
				return [newStoryItem, ...prev];
			}
		});

		setExperienceInputText("");
		setIsSubmittingAnswer(false);

		// Advance question index for this experience or move to next experience
		const allQs = getFocusedQuestionsForExperience(targetEntry || outlineEntries[0]);
		const currentIdx = activeExplorationQuestionIndex[entryId] || 0;
		if (currentIdx + 1 < allQs.length) {
			setActiveExplorationQuestionIndex((prev) => ({
				...prev,
				[entryId]: currentIdx + 1,
			}));
			toast.success("Live draft updated! Moving to the next question.");
		} else {
			// Find next experience in the outline
			const currentEntryIdx = outlineEntries.findIndex((e) => e.id === entryId);
			const nextEntry = outlineEntries[currentEntryIdx + 1];
			if (nextEntry) {
				setSelectedExperienceId(nextEntry.id);
				toast.success(`Completed! Moving to next experience: ${nextEntry.title}`);
			} else {
				toast.success("All experiences explored! Review your final summary.");
			}
		}
	};

	// Handlers for Final Summary Point Editing, Removing, and Adding (Sections 10, 11, 12)
	const handleEditPoint = (entryId: string, index: number, updatedText: string) => {
		if (!updatedText.trim()) return;
		setOutlineEntries((prev) =>
			prev.map((e) => {
				if (e.id === entryId && e.points) {
					const pts = [...e.points];
					pts[index] = updatedText.trim();
					return { ...e, points: pts };
				}
				return e;
			})
		);
		setEditingPointKey(null);
		setEditingPointText("");
		toast.success("Point updated");
	};

	const handleRemovePoint = (entryId: string, index: number) => {
		setOutlineEntries((prev) =>
			prev.map((e) => {
				if (e.id === entryId && e.points) {
					const pts = e.points.filter((_, i) => i !== index);
					return { ...e, points: pts };
				}
				return e;
			})
		);
		toast.info("Point removed");
	};

	const handleAddPointToEntry = (entryId: string, pointText: string) => {
		if (!pointText.trim()) return;
		const clean = pointText.trim().replace(/^[•\-\*\s]+/, "");
		setOutlineEntries((prev) =>
			prev.map((e) => {
				if (e.id === entryId) {
					const pts = e.points ? [...e.points, clean] : [clean];
					return { ...e, points: pts };
				}
				return e;
			})
		);
		setAddingPointEntryId(null);
		setNewPointInputText("");
		toast.success("New point added");
	};

	// Final Confirmation & Content Generation (Section 11 & 12)
	const handleConfirmAndGenerateFinal = () => {
		setShowFinalSummaryModal(false);

		// Commit all verified points into structured stories and localResumeStore
		const workList = outlineEntries.filter((e) => e.category === "work");
		const projList = outlineEntries.filter((e) => e.category === "projects");
		const eduList = outlineEntries.filter((e) => e.category === "education");
		const volList = outlineEntries.filter((e) => e.category === "volunteer");

		const updatedStories: StoryItem[] = outlineEntries.map((e, idx) => {
			const bulletList =
				e.points && e.points.length > 0
					? e.points
					: [e.description || `Built responsive solutions and key features as ${e.title}.`];

			return {
				id: `final_story_${e.id || idx}`,
				companyOrProject: e.organization ? `${e.title} at ${e.organization}` : e.title,
				type: e.category === "projects" ? "project" : "work",
				role: e.title,
				contribution: e.description || bulletList[0] || e.title,
				problem: "",
				approach: "",
				evidenceResult: "",
				finalBullets: bulletList,
				status: "approved",
			};
		});

		setStories(updatedStories);

		// Update resume in API & store
		if (createdResumeId) {
			const existing = localResumeStore.get(createdResumeId);
			const updatedData = buildResumeDataFromState(outlineEntries, selectedTemplate, existing?.data);
			api.updateResume(createdResumeId, { data: updatedData }).catch((err) => {
				console.warn("Failed to update resume on final review:", err);
			});
		}

		toast.success("Final experience content confirmed and saved!");
	};

	// Toggle voice assistant for answering experience question
	const handleToggleVoiceExperience = (entryId: string) => {
		if (isSpeakingAnswer) {
			setIsSpeakingAnswer(false);
			voiceAssistant.stop();
			toast.info("Voice recording stopped");
		} else {
			const baseText = experienceInputText ? experienceInputText.trim() : "";
			setIsSpeakingAnswer(true);
			toast.info("Listening... Click mic or stop when you're done speaking");

			const started = voiceAssistant.start(
				(transcript) => {
					const combined = baseText ? `${baseText} ${transcript}` : transcript;
					setExperienceInputText(combined);
				},
				(err) => {
					console.warn("Speech error:", err);
					setIsSpeakingAnswer(false);
				},
				() => {
					setIsSpeakingAnswer(false);
				}
			);

			if (!started) {
				setIsSpeakingAnswer(false);
			}
		}
	};

	// Voice recording state for Step 3 Story Prompt
	const [isSpeakingPlanStory, setIsSpeakingPlanStory] = useState(false);

	// Toggle voice assistant in Step 3 Story Prompt
	const handleToggleVoicePlanStory = () => {
		if (isSpeakingPlanStory) {
			setIsSpeakingPlanStory(false);
			voiceAssistant.stop();
			toast.info("Voice recording stopped");
		} else {
			const baseText = rawStoryText ? rawStoryText.trim() : "";
			setIsSpeakingPlanStory(true);
			toast.info("Listening... Click mic again when you're done speaking");

			const started = voiceAssistant.start(
				(transcript) => {
					const combined = baseText ? `${baseText} ${transcript}` : transcript;
					setRawStoryText(combined);
				},
				(err) => {
					console.warn("Speech recognition error:", err);
					setIsSpeakingPlanStory(false);
				},
				() => {
					setIsSpeakingPlanStory(false);
				}
			);

			if (!started) {
				setIsSpeakingPlanStory(false);
			}
		}
	};

	// Parse and extract separate stories naturally without inventing details
	const handleAnalyzeNaturalStory = (textToParse?: string) => {
		const text = (textToParse !== undefined ? textToParse : rawStoryText).trim();
		if (!text) {
			toast.error("Please type or speak about your work experience first.");
			return;
		}

		setIsAnalyzingStory(true);

		// Break response into distinct sentences and clauses
		const segments = text
			.split(/(?:\r?\n)+|(?<=[.!?])\s+|;\s*|(?:\s+and\s+(?:also|additionally|then)\s+)/i)
			.map((s) => s.trim())
			.filter((s) => s.length > 8);

		const newEntries: OutlineEntry[] = [];

		for (let i = 0; i < segments.length; i++) {
			const seg = segments[i];
			// Clean leading filler words
			const clean = seg
				.replace(/^(i've\s+done|i've\s+been|i\s+worked\s+on|i\s+have\s+worked\s+on|worked\s+on|i\s+built|built|i\s+created|created|i\s+developed|developed|i\s+helped|helped|i\s+was\s+responsible\s+for|responsible\s+for|i\s+am|my\s+work\s+was)\s+/i, "")
				.trim();

			const titleCase = clean.charAt(0).toUpperCase() + clean.slice(1);
			const lower = seg.toLowerCase();

			let category: OutlineCategory = "work";
			if (lower.includes("degree") || lower.includes("bachelor") || lower.includes("master") || lower.includes("university") || lower.includes("college") || lower.includes("graduated")) {
				category = "education";
			} else if (lower.includes("volunteer") || lower.includes("community") || lower.includes("mentor") || lower.includes("taught") || lower.includes("hackathon") || lower.includes("club")) {
				category = "volunteer";
			} else if (lower.includes("app") || lower.includes("project") || lower.includes("builder") || lower.includes("feature") || lower.includes("website") || lower.includes("tool") || lower.includes("system") || lower.includes("platform")) {
				category = "projects";
			}

			newEntries.push({
				id: `entry_${Date.now()}_${i}`,
				category,
				title: titleCase.replace(/[.,;]+$/, ""),
				organization: lower.includes("for ") ? seg.split(/for /i)[1]?.split(/[,.]/)[0]?.trim() : undefined,
				dates: "Recent",
				description: seg,
			});
		}

		if (newEntries.length === 0) {
			const lower = text.toLowerCase();
			let fallbackCategory: OutlineCategory = "work";
			if (lower.includes("degree") || lower.includes("bachelor") || lower.includes("university") || lower.includes("college")) {
				fallbackCategory = "education";
			} else if (lower.includes("volunteer") || lower.includes("community") || lower.includes("mentor")) {
				fallbackCategory = "volunteer";
			} else if (lower.includes("project") || lower.includes("app") || lower.includes("website")) {
				fallbackCategory = "projects";
			}
			newEntries.push({
				id: `entry_${Date.now()}`,
				category: fallbackCategory,
				title: text.replace(/[.,;]+$/, ""),
				dates: "Recent",
				description: text,
			});
		}

		setOutlineEntries((prev) => {
			// Merge while avoiding exact duplicates and preserving priority order
			const existingTitles = new Set(prev.map((p) => p.title.toLowerCase()));
			const filtered = newEntries.filter((n) => !existingTitles.has(n.title.toLowerCase()));
			// Zoe arranges all collected experiences in priority order based on relevance & strength
			let merged = [...prev];
			for (const item of filtered) {
				merged = insertWithPriority(merged, item);
			}
			return sortEntriesByPriority(merged);
		});

		setIsAnalyzingStory(false);
		setZoeFeedbackMessage(
			`I identified ${newEntries.length} distinct experience${newEntries.length > 1 ? "s" : ""} from what you shared! You can refine each one below or add more details.`
		);
		toast.success(`Zoe recognized ${newEntries.length} separate experiences!`);
	};

	// Voice Simulation with natural speech recognition
	const handleToggleVoiceOutline = () => {
		if (isSpeakingOutline) {
			setIsSpeakingOutline(false);
			voiceAssistant.stop();
			toast.info("Voice recording stopped");
		} else {
			const baseText = rawStoryText ? rawStoryText.trim() : "";
			setIsSpeakingOutline(true);
			toast.info("Listening... Tell Zoe about yourself and your work (click mic when done)");

			const started = voiceAssistant.start(
				(transcript) => {
					const combined = baseText ? `${baseText} ${transcript}` : transcript;
					setRawStoryText(combined);
				},
				(err) => {
					console.warn("Speech recognition error:", err);
					setIsSpeakingOutline(false);
				},
				() => {
					setIsSpeakingOutline(false);
				}
			);

			if (!started) {
				setIsSpeakingOutline(false);
			}
		}
	};

	// Photo file upload
	// Template change handler with localStorage & store synchronization
	const handleSelectTemplate = (templateName: string) => {
		setSelectedTemplate(templateName);
		mixpanelService.track("Template Changed", {
			template: templateName,
			resume_id: createdResumeId || undefined,
			source: "guided_story",
		});
		try {
			const savedDraft = localStorage.getItem("resume_buddy_guided_story_draft");
			const parsedDraft = savedDraft ? JSON.parse(savedDraft) : {};
			parsedDraft.selectedTemplate = templateName;
			parsedDraft.updatedAt = new Date().toISOString();
			localStorage.setItem("resume_buddy_guided_story_draft", JSON.stringify(parsedDraft));

			const manualDraft = localStorage.getItem("resume_buddy_manual_draft");
			const parsedManual = manualDraft ? JSON.parse(manualDraft) : {};
			parsedManual.selectedTemplate = templateName;
			localStorage.setItem("resume_buddy_manual_draft", JSON.stringify(parsedManual));

			if (createdResumeId) {
				const existing = localResumeStore.get(createdResumeId);
				const updatedData = buildResumeDataFromState(outlineEntries, templateName, existing?.data);
				api.updateResume(createdResumeId, { data: updatedData }).catch((err) => {
					console.warn("Failed to update template via API:", err);
				});
			}

			window.dispatchEvent(new Event("resume_template_changed"));
		} catch (e) {
			console.error("Failed to save selected template", e);
		}
	};

	const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		if (!file) return;
		const reader = new FileReader();
		reader.onload = () => {
			if (typeof reader.result === "string") {
				setPictureUrl(reader.result);
				setShowPicture(true);
				toast.success("Profile photo updated!");
			}
		};
		reader.readAsDataURL(file);
	};

	// ── STEP 1: DIRECTION (MATCHING IMAGE 1) ──────────────────────────────────
	if (wizardStep === "direction") {
		return (
			<div
				className="min-h-screen text-slate-100 flex flex-col justify-between p-4 sm:p-8 lg:p-12 font-sans selection:bg-emerald-500/30 selection:text-white"
				style={{ background: "linear-gradient(145deg, #050b14 0%, #0f172a 100%)" }}
			>
				<div className="w-full max-w-4xl mx-auto space-y-10">
					{/* Header Top Bar */}
					<div className="flex items-center justify-between pb-6 border-b border-slate-800/80">
						<button
							type="button"
							onClick={() => navigate({ to: "/dashboard/resumes" as any })}
							className="group inline-flex items-center gap-2 text-sm font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
						>
							<ArrowLeft className="size-4 group-hover:-translate-x-1 transition-transform" />
							<span>Home</span>
						</button>

						{/* Stepper / Breadcrumbs */}
						<div className="flex items-center gap-2 text-xs sm:text-sm font-mono tracking-wider">
							<span className="text-emerald-400 font-bold">1 · Direction</span>
							<span className="text-slate-600">—</span>
							<span className="text-slate-500">2 · Outline</span>
							<span className="text-slate-600">—</span>
							<span className="text-slate-500">3 · Your plan</span>
						</div>
					</div>

					{/* Question Title Block */}
					<div className="space-y-3">
						<div className="flex items-center justify-between">
							<span className="text-xs font-bold uppercase tracking-widest text-emerald-400 block">
								START WITH A DIRECTION
							</span>
							<div className="flex items-center gap-2">
								<button
									type="button"
									onClick={() => speakText("What role are you targeting? Tell Zoe the role you're aiming for.")}
									className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors cursor-pointer px-2.5 py-1 rounded-lg bg-slate-800/60 border border-slate-700/60"
								>
									<Volume2 className="size-3.5 text-emerald-400" />
									<span>Hear again</span>
								</button>
								<button
									type="button"
									onClick={() => {
										setIsAudioMuted((prev) => {
											const next = !prev;
											if (next && typeof window !== "undefined" && "speechSynthesis" in window) {
												window.speechSynthesis.cancel();
											}
											toast.info(next ? "Zoe muted" : "Zoe unmuted");
											return next;
										});
									}}
									className={cn(
										"inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border transition-colors cursor-pointer",
										isAudioMuted
											? "bg-rose-500/10 border-rose-500/30 text-rose-300 hover:bg-rose-500/20"
											: "bg-slate-800/60 border-slate-700/60 text-slate-300 hover:text-white"
									)}
									title={isAudioMuted ? "Unmute Zoe" : "Mute Zoe"}
								>
									{isAudioMuted ? (
										<>
											<VolumeX className="size-3.5 text-rose-400" />
											<span>Unmute</span>
										</>
									) : (
										<>
											<Volume2 className="size-3.5 text-emerald-400" />
											<span>Mute</span>
										</>
									)}
								</button>
							</div>
						</div>
						<h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-white leading-tight">
							What role are you targeting?
						</h1>
						<p className="text-slate-300 text-sm sm:text-base leading-relaxed max-w-xl">
							Tell Zoe the role you're aiming for. You can change it later.
						</p>
					</div>

					{/* Card Container (Image 1) */}
					<div className="rounded-2xl border border-slate-800/80 bg-[#09101d] p-6 sm:p-8 shadow-2xl space-y-6">
						{/* Target role field */}
						<div className="space-y-3">
							<label htmlFor="target-role" className="block text-xs font-semibold text-slate-300">
								What role are you targeting?
							</label>
							<input
								id="target-role"
								type="text"
								value={targetRole}
								onChange={(e) => setTargetRole(e.target.value)}
								placeholder="e.g. Frontend Developer, Product Manager..."
								autoFocus
								className="w-full rounded-xl bg-[#0b1322] border-2 border-emerald-500/50 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-400/20 text-white placeholder:text-slate-500 px-4 py-3.5 text-base font-semibold transition-all outline-none"
							/>

							{/* Suggested Role Pills */}
							<div className="space-y-1.5 pt-1">
								<span className="text-[11px] font-medium text-slate-400">
									Suggestions (or type your own above):
								</span>
								<div className="flex flex-wrap gap-2 mt-3">
									{[
										"Frontend Developer",
										"Backend Developer",
										"Full Stack Developer",
										"UI/UX Designer",
										"Product Manager",
										"Data Analyst",
									].map((role) => (
										<button
											key={role}
											type="button"
											onClick={() => setTargetRole(role)}
											className={cn(
												"px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer border",
												targetRole.toLowerCase() === role.toLowerCase()
													? "bg-emerald-500 text-slate-950 border-emerald-400 shadow-sm"
													: "bg-slate-900/80 text-slate-300 border-slate-700/80 hover:bg-slate-800 hover:text-white"
											)}
										>
											{role}
										</button>
									))}
								</div>
							</div>

							<p className="text-xs text-slate-400 pt-1">
								Not sure of the title? A broad area or level is enough to get started.
							</p>
						</div>

						{/* Optional Job Description Accordion */}
						<div className="pt-1">
							<button
								type="button"
								onClick={() => setShowJobDescription(!showJobDescription)}
								className="inline-flex items-center gap-2 text-xs font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
							>
								{showJobDescription ? (
									<ChevronDown className="size-3.5 text-emerald-400" />
								) : (
									<ChevronRight className="size-3.5 text-slate-400" />
								)}
								<span>I have a job description · Optional</span>
							</button>

							{showJobDescription && (
								<div className="mt-3 animate-in fade-in duration-200">
									<textarea
										rows={4}
										value={jobDescription}
										onChange={(e) => setJobDescription(e.target.value)}
										placeholder="Paste requirements, key skills, or job posting text here to tailor your statements..."
										className="w-full rounded-xl bg-[#0b1322] border border-slate-800 p-3.5 text-xs text-white placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
									/>
								</div>
							)}
						</div>

						{/* Bottom Actions */}
						<div className="flex items-center justify-between pt-4 border-t border-slate-800/80">
							<button
								type="button"
								onClick={() => setWizardStep("outline")}
								className="text-xs sm:text-sm font-semibold text-slate-400 hover:text-white transition-colors cursor-pointer"
							>
								Decide later
							</button>

							<button
								type="button"
								onClick={() => setWizardStep("outline")}
								className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-sm shadow-md shadow-emerald-500/20 active:scale-95 transition-all cursor-pointer"
							>
								<span>Build my outline</span>
								<ArrowRight className="size-4" />
							</button>
						</div>
					</div>
				</div>

				<div className="text-center text-xs text-slate-500 pt-8">
					Step 1 of 3 · Your progress is saved automatically
				</div>
			</div>
		);
	}

	// ── STEP 2: OUTLINE (MATCHING IMAGE 2) ────────────────────────────────────
	if (wizardStep === "outline") {
		return (
			<div
				className="min-h-screen text-slate-100 flex flex-col justify-between p-4 sm:p-8 lg:p-12 font-sans selection:bg-emerald-500/30 selection:text-white"
				style={{ background: "linear-gradient(145deg, #050b14 0%, #0f172a 100%)" }}
			>
				<div className="w-full max-w-4xl mx-auto space-y-10">
					{/* Header Top Bar */}
					<div className="flex items-center justify-between pb-6 border-b border-slate-800/80">
						<div className="flex items-center gap-3">
							<button
								type="button"
								onClick={() => setWizardStep("direction")}
								className="group inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs sm:text-sm font-semibold text-slate-300 hover:text-white hover:border-slate-700 transition-colors cursor-pointer"
								title="Back to Direction (Step 1)"
							>
								<ArrowLeft className="size-4 group-hover:-translate-x-1 transition-transform" />
								<span>Back to Direction</span>
							</button>

							<button
								type="button"
								onClick={() => navigate({ to: "/dashboard/resumes" as any })}
								className="text-xs text-slate-400 hover:text-slate-200 transition-colors cursor-pointer px-2 py-1"
							>
								Dashboard
							</button>
						</div>

						{/* Undo button + Stepper / Breadcrumbs */}
						<div className="flex items-center gap-4">
							<button
								type="button"
								disabled={outlineHistory.length === 0}
								onClick={handleUndoOutline}
								className={cn(
									"inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer",
									outlineHistory.length > 0
										? "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 active:scale-95 shadow-sm"
										: "border-slate-800 bg-slate-900/60 text-slate-600 cursor-not-allowed opacity-50"
								)}
								title={outlineHistory.length > 0 ? "Undo last outline action (Ctrl+Z)" : "No changes to undo"}
							>
								<Undo2 className="size-3.5" />
								<span>Undo</span>
								{outlineHistory.length > 0 && (
									<span className="size-1.5 rounded-full bg-amber-400" />
								)}
							</button>

							<div className="hidden sm:flex items-center gap-2 text-xs sm:text-sm font-mono tracking-wider">
								<button
									type="button"
									onClick={() => setWizardStep("direction")}
									className="text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
								>
									1 · Direction
								</button>
								<span className="text-slate-600">—</span>
								<span className="text-emerald-400 font-bold">2 · Outline</span>
								<span className="text-slate-600">—</span>
								<span className="text-slate-500">3 · Your plan</span>
							</div>
						</div>
					</div>

					{/* Question Title Block */}
					<div className="space-y-3">
						<div className="flex items-center justify-between">
							<span className="text-xs font-bold uppercase tracking-widest text-emerald-400 block">
								A BRIEF OUTLINE
							</span>
							<div className="flex items-center gap-2">
								<button
									type="button"
									onClick={() => speakText("What can we draw from? Add a role, project, activity, or qualification.")}
									className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors cursor-pointer px-2.5 py-1 rounded-lg bg-slate-800/60 border border-slate-700/60"
								>
									<Volume2 className="size-3.5 text-emerald-400" />
									<span>Hear again</span>
								</button>
								<button
									type="button"
									onClick={() => {
										setIsAudioMuted((prev) => {
											const next = !prev;
											if (next && typeof window !== "undefined" && "speechSynthesis" in window) {
												window.speechSynthesis.cancel();
											}
											toast.info(next ? "Zoe muted" : "Zoe unmuted");
											return next;
										});
									}}
									className={cn(
										"inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border transition-colors cursor-pointer",
										isAudioMuted
											? "bg-rose-500/10 border-rose-500/30 text-rose-300 hover:bg-rose-500/20"
											: "bg-slate-800/60 border-slate-700/60 text-slate-300 hover:text-white"
									)}
									title={isAudioMuted ? "Unmute Zoe" : "Mute Zoe"}
								>
									{isAudioMuted ? (
										<>
											<VolumeX className="size-3.5 text-rose-400" />
											<span>Unmute</span>
										</>
									) : (
										<>
											<Volume2 className="size-3.5 text-emerald-400" />
											<span>Mute</span>
										</>
									)}
								</button>
							</div>
						</div>
						<h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-white leading-tight">
							What can we draw from?
						</h1>
						<p className="text-slate-400 text-sm sm:text-base leading-relaxed max-w-xl">
							Add a role, project, activity, or qualification. Start with your most recent or relevant entry—you can add more later.
						</p>
					</div>

					{/* ── STRUCTURED OUTLINE (IMAGE 2) ── */}
					<div className="rounded-2xl border border-slate-800/80 bg-[#09101d] p-6 sm:p-8 shadow-2xl space-y-6">
						{/* Tabs Row */}
						<div className="flex flex-wrap items-center gap-2 pb-2">
							<button
								type="button"
								onClick={() => setOutlineCategory("work")}
								className={cn(
									"px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all cursor-pointer border",
									outlineCategory === "work"
										? "bg-[#0b1f1a] text-emerald-300 border-emerald-500/40 shadow-sm"
										: "bg-slate-900/60 text-slate-400 border-slate-800 hover:bg-slate-800/60 hover:text-white"
								)}
							>
								Work & internships
							</button>

							<button
								type="button"
								onClick={() => setOutlineCategory("projects")}
								className={cn(
									"px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all cursor-pointer border",
									outlineCategory === "projects"
										? "bg-[#0b1f1a] text-emerald-300 border-emerald-500/40 shadow-sm"
										: "bg-slate-900/60 text-slate-400 border-slate-800 hover:bg-slate-800/60 hover:text-white"
								)}
							>
								Projects
							</button>

							<button
								type="button"
								onClick={() => setOutlineCategory("education")}
								className={cn(
									"px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all cursor-pointer border",
									outlineCategory === "education"
										? "bg-[#0b1f1a] text-emerald-300 border-emerald-500/40 shadow-sm"
										: "bg-slate-900/60 text-slate-400 border-slate-800 hover:bg-slate-800/60 hover:text-white"
								)}
							>
								Education
							</button>

							<button
								type="button"
								onClick={() => setOutlineCategory("volunteer")}
								className={cn(
									"px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all cursor-pointer border",
									outlineCategory === "volunteer"
										? "bg-[#0b1f1a] text-emerald-300 border-emerald-500/40 shadow-sm"
										: "bg-slate-900/60 text-slate-400 border-slate-800 hover:bg-slate-800/60 hover:text-white"
								)}
							>
								Volunteering & activities
							</button>
						</div>

						{/* Form Fields: Work & Internships */}
						{outlineCategory === "work" && (
							<div className="space-y-4 pt-1">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
									<div>
										<label className="block text-xs font-semibold text-slate-300 mb-1.5">
											Job title <span className="text-emerald-400 font-bold">*</span>
										</label>
										<input
											type="text"
											value={workTitle}
											onChange={(e) => setWorkTitle(sanitizeToCharactersOnly(e.target.value, true))}
											placeholder="e.g. Frontend Developer"
											autoFocus
											className={`w-full rounded-xl bg-[#0b1322] border ${workTitle && (getCharacterOnlyValidationError(workTitle, "Job title", 2, true) || getTextValidationError(workTitle, "Job title", 2, true)) ? "border-rose-500" : "border-slate-800 focus:border-emerald-400"} text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors`}
										/>
										{workTitle && (getCharacterOnlyValidationError(workTitle, "Job title", 2, true) || getTextValidationError(workTitle, "Job title", 2, true)) && (
											<p className="text-xs text-rose-400 mt-1">{getCharacterOnlyValidationError(workTitle, "Job title", 2, true) || getTextValidationError(workTitle, "Job title", 2, true)}</p>
										)}
									</div>
									<div>
										<label className="block text-xs font-semibold text-slate-300 mb-1.5">
											Company or organization · Optional
										</label>
										<input
											type="text"
											value={workCompany}
											onChange={(e) => setWorkCompany(sanitizeToCharactersOnly(e.target.value, true))}
											placeholder="Organization or context"
											className="w-full rounded-xl bg-[#0b1322] border border-slate-800 focus:border-slate-700 text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors"
										/>
									</div>
								</div>

								<div>
									<label className="block text-xs font-semibold text-slate-300 mb-1.5">
										Dates · Can confirm later
									</label>
									<input
										type="text"
										value={workDates}
										onChange={(e) => setWorkDates(e.target.value)}
										placeholder="e.g. Jul 2023 – Present"
										className={`w-full rounded-xl bg-[#0b1322] border ${workDates && getDatePeriodValidationError(workDates, false) ? "border-rose-500" : "border-slate-800 focus:border-slate-700"} text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors`}
									/>
									{workDates && getDatePeriodValidationError(workDates, false) && (
										<p className="text-xs text-rose-400 mt-1">{getDatePeriodValidationError(workDates, false)}</p>
									)}
								</div>

								<div className="flex items-center justify-between pt-2">
									<span className="text-xs text-slate-400">
										We'll develop the description together.
									</span>
									<button
										type="button"
										onClick={handleAddWorkEntry}
										className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
									>
										<Plus className="size-3.5 text-emerald-400" />
										<span>Add work experience</span>
									</button>
								</div>
							</div>
						)}

						{/* Form Fields: Projects */}
						{outlineCategory === "projects" && (
							<div className="space-y-4 pt-1">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
									<div>
										<label className="block text-xs font-semibold text-slate-300 mb-1.5">
											Project title <span className="text-emerald-400 font-bold">*</span>
										</label>
										<input
											type="text"
											value={projectTitle}
											onChange={(e) => setProjectTitle(sanitizeToCharactersOnly(e.target.value, true))}
											placeholder="e.g. E-Commerce Dashboard"
											autoFocus
											className={`w-full rounded-xl bg-[#0b1322] border ${projectTitle && (getCharacterOnlyValidationError(projectTitle, "Project title", 2, true) || getTextValidationError(projectTitle, "Project title", 2, true)) ? "border-rose-500" : "border-slate-800 focus:border-emerald-400"} text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors`}
										/>
										{projectTitle && (getCharacterOnlyValidationError(projectTitle, "Project title", 2, true) || getTextValidationError(projectTitle, "Project title", 2, true)) && (
											<p className="text-xs text-rose-400 mt-1">{getCharacterOnlyValidationError(projectTitle, "Project title", 2, true) || getTextValidationError(projectTitle, "Project title", 2, true)}</p>
										)}
									</div>
									<div>
										<label className="block text-xs font-semibold text-slate-300 mb-1.5">
											Technologies or role · Optional
										</label>
										<input
											type="text"
											value={projectTech}
											onChange={(e) => setProjectTech(sanitizeToCharactersOnly(e.target.value, true))}
											placeholder="e.g. React, Next.js, Stripe"
											className="w-full rounded-xl bg-[#0b1322] border border-slate-800 focus:border-slate-700 text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors"
										/>
									</div>
								</div>

								<div>
									<label className="block text-xs font-semibold text-slate-300 mb-1.5">
										Dates · Can confirm later
									</label>
									<input
										type="text"
										value={projectDates}
										onChange={(e) => setProjectDates(e.target.value)}
										placeholder="e.g. Jan 2024 – May 2024"
										className={`w-full rounded-xl bg-[#0b1322] border ${projectDates && getDatePeriodValidationError(projectDates, false) ? "border-rose-500" : "border-slate-800 focus:border-slate-700"} text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors`}
									/>
									{projectDates && getDatePeriodValidationError(projectDates, false) && (
										<p className="text-xs text-rose-400 mt-1">{getDatePeriodValidationError(projectDates, false)}</p>
									)}
								</div>

								<div className="flex items-center justify-between pt-2">
									<span className="text-xs text-slate-400">
										We'll develop the description together.
									</span>
									<button
										type="button"
										onClick={handleAddProjectEntry}
										className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
									>
										<Plus className="size-3.5 text-emerald-400" />
										<span>Add project</span>
									</button>
								</div>
							</div>
						)}

						{/* Form Fields: Education */}
						{outlineCategory === "education" && (
							<div className="space-y-4 pt-1">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
									<div>
										<label className="block text-xs font-semibold text-slate-300 mb-1.5">
											Degree or qualification <span className="text-emerald-400 font-bold">*</span>
										</label>
										<input
											type="text"
											value={eduDegree}
											onChange={(e) => setEduDegree(sanitizeToCharactersOnly(e.target.value, true))}
											placeholder="e.g. B.Tech Computer Science"
											autoFocus
											className={`w-full rounded-xl bg-[#0b1322] border ${eduDegree && (getCharacterOnlyValidationError(eduDegree, "Degree or qualification", 2, true) || getTextValidationError(eduDegree, "Degree or qualification", 2, true)) ? "border-rose-500" : "border-slate-800 focus:border-emerald-400"} text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors`}
										/>
										{eduDegree && (getCharacterOnlyValidationError(eduDegree, "Degree or qualification", 2, true) || getTextValidationError(eduDegree, "Degree or qualification", 2, true)) && (
											<p className="text-xs text-rose-400 mt-1">{getCharacterOnlyValidationError(eduDegree, "Degree or qualification", 2, true) || getTextValidationError(eduDegree, "Degree or qualification", 2, true)}</p>
										)}
									</div>
									<div>
										<label className="block text-xs font-semibold text-slate-300 mb-1.5">
											School or university
										</label>
										<input
											type="text"
											value={eduSchool}
											onChange={(e) => setEduSchool(sanitizeToCharactersOnly(e.target.value, true))}
											placeholder="e.g. State University"
											className="w-full rounded-xl bg-[#0b1322] border border-slate-800 focus:border-slate-700 text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors"
										/>
									</div>
								</div>

								<div>
									<label className="block text-xs font-semibold text-slate-300 mb-1.5">
										Dates · Can confirm later
									</label>
									<input
										type="text"
										value={eduDates}
										onChange={(e) => setEduDates(e.target.value)}
										placeholder="e.g. 2020 – 2024"
										className={`w-full rounded-xl bg-[#0b1322] border ${eduDates && getDatePeriodValidationError(eduDates, false) ? "border-rose-500" : "border-slate-800 focus:border-slate-700"} text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors`}
									/>
									{eduDates && getDatePeriodValidationError(eduDates, false) && (
										<p className="text-xs text-rose-400 mt-1">{getDatePeriodValidationError(eduDates, false)}</p>
									)}
								</div>

								<div className="flex items-center justify-between pt-2">
									<span className="text-xs text-slate-400">
										Academic details and certifications.
									</span>
									<button
										type="button"
										onClick={handleAddEducationEntry}
										className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
									>
										<Plus className="size-3.5 text-emerald-400" />
										<span>Add education</span>
									</button>
								</div>
							</div>
						)}

						{/* Form Fields: Volunteering */}
						{outlineCategory === "volunteer" && (
							<div className="space-y-4 pt-1">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
									<div>
										<label className="block text-xs font-semibold text-slate-300 mb-1.5">
											Role or activity <span className="text-emerald-400 font-bold">*</span>
										</label>
										<input
											type="text"
											value={volRole}
											onChange={(e) => setVolRole(sanitizeToCharactersOnly(e.target.value, true))}
											placeholder="e.g. Open Source Contributor"
											autoFocus
											className={`w-full rounded-xl bg-[#0b1322] border ${volRole && (getCharacterOnlyValidationError(volRole, "Role or activity", 2, true) || getTextValidationError(volRole, "Role or activity", 2, true)) ? "border-rose-500" : "border-slate-800 focus:border-emerald-400"} text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors`}
										/>
										{volRole && (getCharacterOnlyValidationError(volRole, "Role or activity", 2, true) || getTextValidationError(volRole, "Role or activity", 2, true)) && (
											<p className="text-xs text-rose-400 mt-1">{getCharacterOnlyValidationError(volRole, "Role or activity", 2, true) || getTextValidationError(volRole, "Role or activity", 2, true)}</p>
										)}
									</div>
									<div>
										<label className="block text-xs font-semibold text-slate-300 mb-1.5">
											Organization · Optional
										</label>
										<input
											type="text"
											value={volOrg}
											onChange={(e) => setVolOrg(sanitizeToCharactersOnly(e.target.value, true))}
											placeholder="Organization or community"
											className="w-full rounded-xl bg-[#0b1322] border border-slate-800 focus:border-slate-700 text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors"
										/>
									</div>
								</div>

								<div>
									<label className="block text-xs font-semibold text-slate-300 mb-1.5">
										Dates · Can confirm later
									</label>
									<input
										type="text"
										value={volDates}
										onChange={(e) => setVolDates(e.target.value)}
										placeholder="e.g. 2023"
										className={`w-full rounded-xl bg-[#0b1322] border ${volDates && getDatePeriodValidationError(volDates, false) ? "border-rose-500" : "border-slate-800 focus:border-slate-700"} text-white placeholder:text-slate-600 px-4 py-3 text-sm outline-none transition-colors`}
									/>
									{volDates && getDatePeriodValidationError(volDates, false) && (
										<p className="text-xs text-rose-400 mt-1">{getDatePeriodValidationError(volDates, false)}</p>
									)}
								</div>

								<div className="flex items-center justify-between pt-2">
									<span className="text-xs text-slate-400">
										Extracurriculars, leadership, and community roles.
									</span>
									<button
										type="button"
										onClick={handleAddVolunteerEntry}
										className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
									>
										<Plus className="size-3.5 text-emerald-400" />
										<span>Add activity</span>
									</button>
								</div>
							</div>
						)}

						{/* List of Captured Outline Entries */}
						{outlineEntries.length > 0 && (
							<div className="pt-4 border-t border-slate-800/80 space-y-2">
								<span className="text-xs font-semibold text-slate-300 block">
									Captured in your outline ({outlineEntries.length})
								</span>
								<div className="flex flex-wrap gap-2">
									{outlineEntries.map((entry) => (
										<div
											key={entry.id}
											className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-700 bg-slate-900/80 text-xs text-slate-200 shadow-sm"
										>
											<span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 uppercase">
												{entry.category}
											</span>
											<span className="font-semibold text-white">{entry.title}</span>
											{entry.organization && <span className="text-slate-400">· {entry.organization}</span>}
											<button
												type="button"
												onClick={() => handleRemoveEntry(entry.id)}
												className="text-slate-500 hover:text-rose-400 transition-colors cursor-pointer ml-1"
											>
												<X className="size-3.5" />
											</button>
										</div>
									))}
								</div>
							</div>
						)}
					</div>

					{/* Voice Recording Accordion */}
					<div className="space-y-3">
						<button
							type="button"
							onClick={() => setShowVoiceOption(!showVoiceOption)}
							className="inline-flex items-center gap-2 text-xs font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
						>
							{showVoiceOption ? (
								<ChevronDown className="size-3.5 text-emerald-400" />
							) : (
								<ChevronRight className="size-3.5 text-slate-400" />
							)}
							<span>Prefer to speak your outline?</span>
						</button>

						{showVoiceOption && (
							<div className="rounded-2xl border border-emerald-500/30 bg-[#081b22]/90 p-5 flex items-center justify-between gap-4 animate-in fade-in duration-200">
								<div className="space-y-1">
									<div className="flex items-center gap-2 text-xs font-bold text-emerald-400">
										<Mic className="size-3.5" />
										<span>Voice Outline Assistant</span>
									</div>
									<p className="text-xs text-slate-300">
										Speak freely about your recent experiences. Zoe will extract roles, tools, and timelines.
									</p>
								</div>
								<button
									type="button"
									onClick={handleToggleVoiceOutline}
									className={cn(
										"inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-sm",
										isSpeakingOutline
											? "bg-rose-500 text-white animate-pulse"
											: "bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950"
									)}
								>
									<Mic className="size-4" />
									<span>{isSpeakingOutline ? "Stop Recording" : "Start Speaking"}</span>
								</button>
							</div>
						)}

						{/* Bottom Actions Bar (Image 2) */}
						<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-6 border-t border-slate-800/80">
							<div className="space-y-1">
								<div className="flex items-center gap-4">
									<button
										type="button"
										onClick={() => setWizardStep("direction")}
										className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
									>
										<ArrowLeft className="size-3.5" />
										<span>Back to direction</span>
									</button>

									{outlineHistory.length > 0 && (
										<button
											type="button"
											onClick={handleUndoOutline}
											className="inline-flex items-center gap-1 text-xs font-semibold text-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
											title="Undo last change"
										>
											<Undo2 className="size-3" />
											<span>Undo last entry</span>
										</button>
									)}
								</div>
								<p className="text-xs text-slate-500">
									Start with one item if you like. There is no need to list everything before seeing your draft.
								</p>
							</div>

							<div className="flex items-center gap-3">
								<button
									type="button"
									onClick={() => setWizardStep("direction")}
									className="px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 font-semibold text-xs transition-all cursor-pointer"
								>
									Back
								</button>

								<button
									type="button"
									onClick={handleSeeMyPlan}
									className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-sm shadow-md shadow-emerald-500/20 active:scale-95 transition-all cursor-pointer shrink-0"
								>
									<span>See my plan</span>
									<ArrowRight className="size-4" />
								</button>
							</div>
						</div>
					</div>
				</div>

				<div className="text-center text-xs text-slate-500 pt-8">
					Step 2 of 3 · Your progress is saved automatically
				</div>
			</div>
		);
	}

	// ── STEP 3: YOUR PLAN / THE EDITOR WORKSPACE ──────────────────────────────
	return (
		<div className="flex flex-col min-h-screen w-full flex-1 text-slate-100 font-sans bg-[#060b11]">
			{/* Brand Header matching media_1795108245275_5bc0accd.png */}
			<div className="w-full border-b border-slate-800/90 bg-[#040810] px-6 sm:px-8 py-3 flex items-center justify-between gap-4">
				{/* Left: Resume Buddy logo + brand name (Clickable to go to dashboard) */}
				<div className="flex items-center gap-3">
					<button
						type="button"
						onClick={() => navigate({ to: "/dashboard/resumes" as any })}
						className="flex items-center gap-2.5 hover:opacity-90 active:scale-98 transition-all cursor-pointer group"
						title="Go to dashboard"
					>
						<img
							src="/zoe-icon.png"
							alt="Resume Buddy"
							className="size-8 rounded-full object-cover bg-slate-100 p-[2px] shadow-sm group-hover:ring-2 group-hover:ring-emerald-400/50 transition-all"
						/>
						<span className="font-extrabold text-white text-base sm:text-lg tracking-tight group-hover:text-emerald-300 transition-colors">
							Resume Buddy
						</span>
					</button>
				</div>

				{/* Right: Mute toggle + User pill + Logout button */}
				<div className="flex items-center gap-3">
					<button
						type="button"
						onClick={() => {
							setIsAudioMuted((prev) => {
								const next = !prev;
								if (next && typeof window !== "undefined" && "speechSynthesis" in window) {
									window.speechSynthesis.cancel();
								}
								toast.info(next ? "Zoe voice muted" : "Zoe voice unmuted");
								return next;
							});
						}}
						className={cn(
							"inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-medium transition-all cursor-pointer",
							isAudioMuted
								? "border-rose-500/40 bg-rose-950/50 text-rose-300 hover:bg-rose-900/60"
								: "border-emerald-500/40 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/60"
						)}
						title={isAudioMuted ? "Click to unmute Zoe voice" : "Click to mute Zoe voice"}
					>
						{isAudioMuted ? (
							<>
								<VolumeX className="size-3.5 text-rose-400" />
								<span>Zoe Muted</span>
							</>
						) : (
							<>
								<Volume2 className="size-3.5 text-emerald-400" />
								<span>Voice On</span>
							</>
						)}
					</button>

					<div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full border border-slate-700/80 bg-slate-900/90 text-slate-200 text-xs font-semibold">
						<span className="size-2 rounded-full bg-emerald-400" />
						<span>{fullName || "User"}</span>
					</div>

					<button
						type="button"
						onClick={() => {
							toast.info("Logged out");
							logout();
						}}
						className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-slate-700/80 bg-slate-900/90 text-slate-400 hover:text-slate-200 text-xs font-medium transition-colors cursor-pointer"
					>
						<LogOut className="size-3 text-slate-400" />
						<span>Log out</span>
					</button>
				</div>
			</div>

			{/* Top Navigation Header: 01 Your plan, 02 Your stories, 03 Details, 04 Review & export */}
			<header className="sticky top-0 z-30 w-full border-b border-slate-800/80 bg-[#070d14]/95 backdrop-blur-md px-6 sm:px-8 py-3.5">
				<div className="flex items-center justify-between gap-4 w-full">
					{/* Left: 01 Your plan, 02 Your stories, 03 Details, 04 Review & export */}
					<nav className="flex items-center gap-6 sm:gap-8 text-xs sm:text-sm font-semibold tracking-wide">
						<button
							type="button"
							onClick={() => setActiveTab("plan")}
							className={cn(
								"pb-3 -mb-3.5 transition-all cursor-pointer flex items-center gap-1.5",
								activeTab === "plan"
									? "text-[#ccf873] border-b-2 border-[#ccf873] font-bold"
									: "text-slate-400 hover:text-slate-200"
							)}
						>
							<span className={cn(
								"text-[11px] font-mono",
								activeTab === "plan" ? "text-[#ccf873]" : "text-slate-500"
							)}>01</span>
							<span>Your plan</span>
						</button>

						<button
							type="button"
							onClick={() => setActiveTab("stories")}
							className={cn(
								"pb-3 -mb-3.5 transition-all cursor-pointer flex items-center gap-1.5",
								activeTab === "stories"
									? "text-[#ccf873] border-b-2 border-[#ccf873] font-bold"
									: "text-slate-400 hover:text-slate-200"
							)}
						>
							<span className={cn(
								"text-[11px] font-mono",
								activeTab === "stories" ? "text-[#ccf873]" : "text-slate-500"
							)}>02</span>
							<span>Your stories</span>
						</button>

						<button
							type="button"
							onClick={() => setActiveTab("details")}
							className={cn(
								"pb-3 -mb-3.5 transition-all cursor-pointer flex items-center gap-1.5",
								activeTab === "details"
									? "text-[#ccf873] border-b-2 border-[#ccf873] font-bold"
									: "text-slate-400 hover:text-slate-200"
							)}
						>
							<span className={cn(
								"text-[11px] font-mono",
								activeTab === "details" ? "text-[#ccf873]" : "text-slate-500"
							)}>03</span>
							<span>Details</span>
						</button>

						<button
							type="button"
							onClick={() => setActiveTab("export")}
							className={cn(
								"pb-3 -mb-3.5 transition-all cursor-pointer flex items-center gap-1.5",
								activeTab === "export"
									? "text-[#ccf873] border-b-2 border-[#ccf873] font-bold"
									: "text-slate-400 hover:text-slate-200"
							)}
						>
							<span className={cn(
								"text-[11px] font-mono",
								activeTab === "export" ? "text-[#ccf873]" : "text-slate-500"
							)}>04</span>
							<span>Review & export</span>
						</button>
					</nav>

					{/* Right: Final Review, Direction, Save & leave */}
					<div className="flex items-center gap-4 sm:gap-5 text-xs sm:text-sm font-semibold text-slate-300">
						<FinalReviewButton
							isRunning={isRunningFinalReview}
							reviewAttempts={reviewAttempts}
							onClick={handleFinalReviewWithAI}
							label={isRunningFinalReview ? "Reviewing..." : "Final Review"}
							className="px-3.5 py-1.5 text-xs"
							hideLabelOnMobile
							dataTour="btn-final-review"
						/>

						{finalReviewResult && !isRunningFinalReview && (
							<button
								type="button"
								onClick={() => setShowFinalReviewDrawer(true)}
								className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 text-xs font-semibold transition-colors cursor-pointer"
								title="View last Final Review results"
							>
								<span>Score: {finalReviewResult.overall_score}/100</span>
							</button>
						)}

						<button
							type="button"
							onClick={() => setWizardStep("direction")}
							className="inline-flex items-center gap-2 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
						>
							<Compass className="size-4 text-slate-400" />
							<span className="hidden sm:inline">Direction</span>
						</button>

						<button
							type="button"
							onClick={() => {
								toast.success("Progress saved! Returning to dashboard.");
								navigate({ to: "/dashboard/resumes" as any });
							}}
							className="inline-flex items-center gap-2 text-slate-300 hover:text-white transition-colors cursor-pointer"
						>
							<LogOut className="size-4 text-slate-400" />
							<span className="hidden sm:inline">Save & leave</span>
						</button>
					</div>
				</div>
			</header>

			{/* Main Workspace Body: Split Left Plan & Right Live Preview */}
			<div className="flex flex-col lg:flex-row flex-1 w-full min-h-0">
				{/* Left Column: Interactive Plan & Editor Tools */}
				<main className="flex-1 min-w-0 p-6 sm:p-8 lg:p-10 overflow-y-auto">

					{/* TAB 1: PLAN VIEW */}
					{activeTab === "plan" && (
						<div className="space-y-6">
							{/* Sub-header meta row: Target Role (Editable), Saved on this device, Hide resume toggle */}
							<div className="flex items-center justify-between text-xs text-slate-400 pt-1">
								{isEditingResumeTitle ? (
									<div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
										<input
											type="text"
											value={tempResumeTitle}
											onChange={(e) => setTempResumeTitle(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													const trimmed = tempResumeTitle.trim();
													if (trimmed) {
														setTargetRole(trimmed);
														if (createdResumeId) {
															localResumeStore.update(createdResumeId, { name: `${trimmed} Resume` });
														}
														try {
															const saved = localStorage.getItem("resume_buddy_guided_story_draft");
															if (saved) {
																const p = JSON.parse(saved);
																p.targetRole = trimmed;
																localStorage.setItem("resume_buddy_guided_story_draft", JSON.stringify(p));
															}
														} catch { }
														toast.success("Resume title updated");
													}
													setIsEditingResumeTitle(false);
												} else if (e.key === "Escape") {
													setIsEditingResumeTitle(false);
												}
											}}
											autoFocus
											className="text-xs font-semibold text-white bg-slate-900 border border-emerald-500 rounded px-2 py-0.5 focus:outline-none"
											placeholder="Resume role/title..."
										/>
										<button
											type="button"
											onClick={() => {
												const trimmed = tempResumeTitle.trim();
												if (trimmed) {
													setTargetRole(trimmed);
													if (createdResumeId) {
														localResumeStore.update(createdResumeId, { name: `${trimmed} Resume` });
													}
													try {
														const saved = localStorage.getItem("resume_buddy_guided_story_draft");
														if (saved) {
															const p = JSON.parse(saved);
															p.targetRole = trimmed;
															localStorage.setItem("resume_buddy_guided_story_draft", JSON.stringify(p));
														}
													} catch { }
													toast.success("Resume title updated");
												}
												setIsEditingResumeTitle(false);
											}}
											className="p-1 rounded bg-emerald-500 text-slate-950 hover:bg-emerald-400 transition-colors cursor-pointer"
										>
											<Check className="size-3 stroke-[3]" />
										</button>
										<button
											type="button"
											onClick={() => setIsEditingResumeTitle(false)}
											className="p-1 rounded bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer"
										>
											<X className="size-3" />
										</button>
									</div>
								) : (
									<div className="flex items-center gap-1.5 group/editname">
										<span className="font-semibold text-slate-300">
											{targetRole || "Frontend Developer"}
										</span>
										<button
											type="button"
											onClick={() => {
												setTempResumeTitle(targetRole || "Frontend Developer");
												setIsEditingResumeTitle(true);
											}}
											className="p-1 text-slate-500 hover:text-emerald-400 transition-colors cursor-pointer rounded"
											title="Edit resume role / title"
										>
											<Pencil className="size-3" />
										</button>
									</div>
								)}

								<div className="flex items-center gap-4">
									<span className="flex items-center gap-1.5 text-[11px] text-slate-400">
										<span className="size-1.5 rounded-full bg-emerald-400" />
										<span>Saved on this device</span>
									</span>

									<button
										type="button"
										onClick={() => setHideResumePreview(!hideResumePreview)}
										className="flex items-center gap-1.5 hover:text-white transition-colors cursor-pointer"
									>
										<span>{hideResumePreview ? "👁 Show resume" : "👁 Hide resume"}</span>
									</button>
								</div>
							</div>

							{/* Hero Header matching screenshot */}
							<div className="space-y-1.5 pt-1">
								<span className="text-[10px] font-mono tracking-widest uppercase text-emerald-400 font-bold block">
									A ROUTE, AT YOUR PACE
								</span>
								<h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">
									Let's bring your story out.
								</h1>
								<p className="text-xs sm:text-sm text-slate-400 max-w-xl">
									One useful step at a time. Zoe puts the most useful step first; you can choose anything.
								</p>
							</div>

							{/* DYNAMIC TOP CARD:
						    - If the user has completed at least 1 story (e.g. work experience has bullets),
						      or all stories are finished, show the next section prompt (Image 1: "ZOE / YOUR NEXT SECTION - What about projects?")
						      unless dismissed.
						    - When an entry is pending and no story is completed yet:
						      Show Image 2: "ZOE / YOUR NEXT STEP - Zoe suggests <Role> - Talk through this"
						*/}
							{(() => {
								const sorted = sortEntriesByPriority(outlineEntries);
								const pendingEntry = sorted.find((e) => !e.points || e.points.length === 0);
								const hasCompletedStory = sorted.some((e) => e.points && e.points.length > 0);

								// Determine which section to suggest next based on what's in the outline
								const hasProjects = outlineEntries.some((e) => e.category === "projects");
								const hasEducation = outlineEntries.some((e) => e.category === "education");
								const nextSuggestedCategory: "projects" | "education" | "volunteer" = !hasProjects
									? "projects"
									: !hasEducation
										? "education"
										: "volunteer";

								// If user has completed a story, promote the next section prompt (matching user request and screenshot 1)
								if (hasCompletedStory && !dismissedPlanSectionPrompt) {
									return (
										<div className="rounded-2xl border border-indigo-500/30 bg-[#0e1124] p-6 sm:p-7 shadow-xl relative overflow-hidden space-y-4">
											<div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-indigo-300">
												<div className="flex items-center gap-2">
													<span className="size-2 rounded-full bg-indigo-400" />
													<span>ZOE / YOUR NEXT SECTION</span>
												</div>
												<button
													type="button"
													onClick={() => {
														setQuickAddCategory(nextSuggestedCategory);
														setQuickAddSectionModalOpen(true);
													}}
													className="p-1 rounded text-indigo-400/70 hover:text-indigo-300 transition-colors cursor-pointer"
													title={`Add ${nextSuggestedCategory}`}
												>
													<ExternalLink className="size-3.5" />
												</button>
											</div>

											<div className="space-y-1">
												<h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
													{nextSuggestedCategory === "projects" && "What about projects?"}
													{nextSuggestedCategory === "education" && "What about education?"}
													{nextSuggestedCategory === "volunteer" && "What about volunteering & activities?"}
												</h2>
												<p className="text-xs sm:text-sm text-slate-300 pt-0.5">
													{nextSuggestedCategory === "projects" && "Have you built something through coursework, personal practice, freelance work, or volunteering that you would like to include?"}
													{nextSuggestedCategory === "education" && "Degrees, bootcamps, certifications, or coursework you'd like highlighted on your resume."}
													{nextSuggestedCategory === "volunteer" && "Community leadership, mentoring, clubs, or extracurricular initiatives."}
												</p>
											</div>

											<div className="pt-2 flex flex-wrap items-center gap-3">
												<button
													type="button"
													onClick={() => {
														setQuickAddCategory(nextSuggestedCategory);
														setQuickAddSectionModalOpen(true);
													}}
													className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs sm:text-sm shadow-md transition-all cursor-pointer"
												>
													<span>+ Add a {nextSuggestedCategory === "projects" ? "project" : nextSuggestedCategory === "education" ? "degree" : "activity"}</span>
												</button>
												<button
													type="button"
													onClick={() => {
														toast.info(`Noted! We'll proceed without ${nextSuggestedCategory} for now.`);
														setDismissedPlanSectionPrompt(true);
													}}
													className="px-5 py-2.5 rounded-xl border border-slate-700/80 bg-slate-900 hover:bg-slate-800 text-slate-300 font-bold text-xs sm:text-sm transition-all cursor-pointer"
												>
													Nothing to add here
												</button>
												<button
													type="button"
													onClick={() => {
														toast.info(`You can return to add ${nextSuggestedCategory} whenever you're ready.`);
														setDismissedPlanSectionPrompt(true);
													}}
													className="text-xs text-slate-400 hover:text-slate-200 font-semibold px-2 py-1 transition-colors cursor-pointer"
												>
													Decide later
												</button>
											</div>
										</div>
									);
								}

								// If there is an unfinished entry, show IMAGE 2 (Featured Next Step)
								if (pendingEntry) {
									return (
										<div className="rounded-2xl border border-emerald-500/30 bg-gradient-to-b from-[#0c2217] via-[#081912] to-[#050f0b] p-6 sm:p-7 shadow-xl relative overflow-hidden space-y-5">
											<div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-emerald-300">
												<div className="flex items-center gap-2">
													<span className="size-2 rounded-full bg-emerald-400 animate-pulse" />
													<span>ZOE / YOUR NEXT STEP</span>
												</div>
												<button
													type="button"
													onClick={() => {
														setActiveTab("stories");
														setSelectedExperienceId(pendingEntry.id);
														setInterviewActiveEntryId(pendingEntry.id);
														setStoriesViewMode("interview");
													}}
													className="p-1 rounded text-emerald-400/70 hover:text-emerald-300 transition-colors cursor-pointer"
													title={`Explore ${pendingEntry.title}`}
												>
													<ExternalLink className="size-3.5" />
												</button>
											</div>

											<div className="space-y-1.5">
												<span className="text-xs text-emerald-400/90 font-medium block">
													Zoe suggests
												</span>
												<h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
													{pendingEntry.title}
												</h2>
												<p className="text-xs sm:text-sm text-slate-300">
													Talk through the main things you did here. Zoe drafts a statement for each.
												</p>
												<div className="text-xs text-slate-400 pt-1 flex items-center gap-1.5">
													<span className="text-[10px] font-mono text-emerald-400 font-bold uppercase tracking-wider">WHY THIS FIRST</span>
													<span>It's your most recent role and close to your target role.</span>
												</div>
											</div>

											<div className="pt-2 flex flex-wrap items-center gap-4">
												<button
													type="button"
													onClick={() => {
														setActiveTab("stories");
														setSelectedExperienceId(pendingEntry.id);
														setInterviewActiveEntryId(pendingEntry.id);
														setStoriesViewMode("interview");
													}}
													className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-extrabold text-xs sm:text-sm shadow-lg shadow-emerald-500/20 active:scale-95 transition-all cursor-pointer"
												>
													<Mic className="size-4 text-slate-950" />
													<span>Talk through this</span>
												</button>

												<span className="text-xs text-emerald-300/60">
													You can choose a different step below.
												</span>
											</div>

											<div className="flex items-center justify-between pt-4 border-t border-emerald-500/10 text-[10px] font-mono text-emerald-400/60">
												<span>{hasCompletedStory ? "2 OF 10 PLAN ITEMS FINISHED" : "0 OF 10 PLAN ITEMS FINISHED"}</span>
												<div className="flex items-center gap-1">
													<span className="size-1 rounded-full bg-emerald-500/40" />
													<span className="size-1 rounded-full bg-emerald-500/40" />
													<span className="size-1 rounded-full bg-emerald-500/40" />
												</div>
											</div>
										</div>
									);
								}

								// If all current experiences have statements and section prompt was dismissed, show standard next section:
								return (
									<div className="rounded-2xl border border-indigo-500/30 bg-[#0e1124] p-6 sm:p-7 shadow-xl relative overflow-hidden space-y-4">
										<div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-indigo-300">
											<div className="flex items-center gap-2">
												<span className="size-2 rounded-full bg-indigo-400" />
												<span>ZOE / YOUR NEXT SECTION</span>
											</div>
											<ExternalLink className="size-3.5 text-indigo-400/60" />
										</div>

										<div className="space-y-1">
											<h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
												{nextSuggestedCategory === "projects" && "What about projects?"}
												{nextSuggestedCategory === "education" && "What about education?"}
												{nextSuggestedCategory === "volunteer" && "What about volunteering & activities?"}
											</h2>
											<p className="text-xs sm:text-sm text-slate-300 pt-0.5">
												{nextSuggestedCategory === "projects" && "Have you built something through coursework, personal practice, freelance work, or volunteering that you would like to include?"}
												{nextSuggestedCategory === "education" && "Degrees, bootcamps, certifications, or coursework you'd like highlighted on your resume."}
												{nextSuggestedCategory === "volunteer" && "Community leadership, mentoring, clubs, or extracurricular initiatives."}
											</p>
										</div>

										<div className="pt-2 flex flex-wrap items-center gap-3">
											<button
												type="button"
												onClick={() => {
													setQuickAddCategory(nextSuggestedCategory);
													setQuickAddSectionModalOpen(true);
												}}
												className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs sm:text-sm shadow-md transition-all cursor-pointer"
											>
												<span>+ Add a {nextSuggestedCategory === "projects" ? "project" : nextSuggestedCategory === "education" ? "degree" : "activity"}</span>
											</button>
											<button
												type="button"
												onClick={() => toast.info(`Noted! We'll proceed without ${nextSuggestedCategory} for now.`)}
												className="px-5 py-2.5 rounded-xl border border-slate-700/80 bg-slate-900 hover:bg-slate-800 text-slate-300 font-bold text-xs sm:text-sm transition-all cursor-pointer"
											>
												Nothing to add here
											</button>
											<button
												type="button"
												onClick={() => toast.info(`You can return to add ${nextSuggestedCategory} whenever you're ready.`)}
												className="text-xs text-slate-400 hover:text-slate-200 font-semibold px-2 py-1 transition-colors cursor-pointer"
											>
												Decide later
											</button>
										</div>
									</div>
								);
							})()}

							{/* SECTION 1: Your experience (Ordered by what will strengthen the resume most) */}
							<div className="space-y-4 pt-3">
								<div className="flex items-center justify-between">
									<h3 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
										Your experience
									</h3>
									<span className="text-xs text-slate-400">
										Ordered by what will strengthen the resume most.
									</span>
								</div>

								<div className="space-y-3">
									{sortEntriesByPriority(outlineEntries).map((entry) => {
										const isFinished = (entry.points && entry.points.length > 0);
										const subtitle = isFinished
											? "You're finished with this entry for now. Reopen it whenever you like."
											: "Talk through the main things you did here. Zoe drafts a statement for each.";

										return (
											<div
												key={entry.id}
												className="rounded-xl border border-slate-800/90 bg-[#070e18] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-slate-700 transition-all"
											>
												<div className="space-y-1.5 flex-1 min-w-0">
													<div className="flex items-center gap-2">
														{isFinished ? (
															<span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 font-semibold border border-emerald-500/30">
																Done
															</span>
														) : (
															<span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-semibold border border-slate-700">
																To do
															</span>
														)}
														<h4 className="text-sm font-bold text-white truncate">
															{entry.title}
														</h4>
													</div>
													<p className="text-xs text-slate-400 leading-relaxed">
														{subtitle}
													</p>
												</div>

												<div className="flex items-center gap-2 shrink-0">
													<button
														type="button"
														onClick={() => {
															setActiveTab("stories");
															setSelectedExperienceId(entry.id);
															setInterviewActiveEntryId(entry.id);
															if (isFinished) {
																setStoriesViewMode("overview");
															} else {
																setStoriesViewMode("interview");
															}
														}}
														className="px-4 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
													>
														Open
													</button>
													{!isFinished && (
														<button
															type="button"
															onClick={() => {
																toast.info(`Saved ${entry.title} for later.`);
															}}
															className="px-3 py-1.5 rounded-lg text-slate-500 hover:text-slate-300 text-xs font-semibold transition-colors cursor-pointer"
														>
															Later
														</button>
													)}
												</div>
											</div>
										);
									})}
								</div>
							</div>

							{/* SECTION 2: Final checks (Quick steps before you export) */}
							<div className="space-y-4 pt-6">
								<div className="flex items-center justify-between">
									<h3 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
										Final checks
									</h3>
									<span className="text-xs text-slate-400">
										Quick steps before you export.
									</span>
								</div>

								<div className="space-y-3">
									{/* Card 1: Anything else to include? */}
									<div className="rounded-xl border border-slate-800/90 bg-[#070e18] p-4 sm:p-5 space-y-3 hover:border-slate-700 transition-all">
										<div className="space-y-1">
											<div className="flex items-center gap-2">
												<span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-semibold border border-slate-700">
													1 of 4 checked
												</span>
											</div>
											<h4 className="text-sm font-bold text-white">Anything else to include?</h4>
											<p className="text-xs text-slate-400">
												Still to check: Projects, Volunteering & activities, Education. Nothing to add is fine.
											</p>
										</div>
										<div className="pt-1">
											<button
												type="button"
												onClick={() => {
													setActiveTab("stories");
													setStoriesViewMode("overview");
												}}
												className="inline-flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer"
											>
												<span>► Check each section</span>
											</button>
										</div>
									</div>

									{/* Card 2: Confirm contact details */}
									<div className="rounded-xl border border-slate-800/90 bg-[#070e18] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-slate-700 transition-all">
										<div className="space-y-1.5 flex-1 min-w-0">
											<div className="flex items-center gap-2">
												<span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-semibold border border-slate-700">
													To do
												</span>
												<h4 className="text-sm font-bold text-white">Confirm contact details</h4>
											</div>
											<p className="text-xs text-slate-400 leading-relaxed">
												Add your name and a way for employers to contact you.
											</p>
										</div>
										<div className="flex items-center gap-2 shrink-0">
											<button
												type="button"
												onClick={() => {
													setActiveTab("details");
													setDetailsSubTab("contact");
												}}
												className="px-3.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
											>
												Open
											</button>
											<button
												type="button"
												onClick={() => toast.info("Contact details check saved for later.")}
												className="px-3 py-1.5 rounded-lg text-slate-500 hover:text-slate-300 text-xs font-semibold transition-colors cursor-pointer"
											>
												Later
											</button>
										</div>
									</div>

									{/* Card 3: Confirm entry dates */}
									<div className="rounded-xl border border-slate-800/90 bg-[#070e18] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-slate-700 transition-all">
										<div className="space-y-1.5 flex-1 min-w-0">
											<div className="flex items-center gap-2">
												<span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-semibold border border-slate-700">
													To do
												</span>
												<h4 className="text-sm font-bold text-white">Confirm entry dates</h4>
											</div>
											<p className="text-xs text-slate-400 leading-relaxed">
												Some entries still have dates to confirm before applying.
											</p>
										</div>
										<div className="flex items-center gap-2 shrink-0">
											<button
												type="button"
												onClick={() => {
													setActiveTab("details");
													setDetailsSubTab("summary");
												}}
												className="px-3.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
											>
												Open
											</button>
											<button
												type="button"
												onClick={() => toast.info("Entry dates check saved for later.")}
												className="px-3 py-1.5 rounded-lg text-slate-500 hover:text-slate-300 text-xs font-semibold transition-colors cursor-pointer"
											>
												Later
											</button>
										</div>
									</div>

									{/* Card 4: Review skills */}
									<div className="rounded-xl border border-slate-800/90 bg-[#070e18] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-slate-700 transition-all">
										<div className="space-y-1.5 flex-1 min-w-0">
											<div className="flex items-center gap-2">
												<span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-semibold border border-slate-700">
													To do
												</span>
												<h4 className="text-sm font-bold text-white">Review skills</h4>
											</div>
											<p className="text-xs text-slate-400 leading-relaxed">
												Only include skills you can use and explain. Suggestions need your confirmation.
											</p>
										</div>
										<div className="flex items-center gap-2 shrink-0">
											<button
												type="button"
												onClick={() => {
													setActiveTab("details");
													setDetailsSubTab("skills");
												}}
												className="px-3.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
											>
												Open
											</button>
											<button
												type="button"
												onClick={() => toast.info("Skills review saved for later.")}
												className="px-3 py-1.5 rounded-lg text-slate-500 hover:text-slate-300 text-xs font-semibold transition-colors cursor-pointer"
											>
												Later
											</button>
										</div>
									</div>

									{/* Card 5: Review layout and export */}
									<div className="rounded-xl border border-slate-800/90 bg-[#070e18] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-slate-700 transition-all">
										<div className="space-y-1.5 flex-1 min-w-0">
											<div className="flex items-center gap-2">
												<span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-semibold border border-slate-700">
													To do
												</span>
												<h4 className="text-sm font-bold text-white">Review layout and export</h4>
											</div>
											<p className="text-xs text-slate-400 leading-relaxed">
												Check facts, wording, spacing, and page breaks in the final document.
											</p>
										</div>
										<div className="flex items-center gap-2 shrink-0">
											<button
												type="button"
												onClick={() => setActiveTab("export")}
												className="px-3.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
											>
												Open
											</button>
											<button
												type="button"
												onClick={() => toast.info("Review & export saved for later.")}
												className="px-3 py-1.5 rounded-lg text-slate-500 hover:text-slate-300 text-xs font-semibold transition-colors cursor-pointer"
											>
												Later
											</button>
										</div>
									</div>
								</div>

								{/* Optional opportunities accordion */}
								<div className="pt-2">
									<button
										type="button"
										onClick={() => {
											setActiveTab("stories");
											setStoryCategoryFilter("projects");
										}}
										className="text-xs text-slate-400 hover:text-slate-200 flex items-center gap-1.5 font-medium transition-colors"
									>
										<span>►</span>
										<span>Optional opportunities</span>
									</button>
								</div>
							</div>
						</div>
					)}

					{/* TAB 2: STORIES (YOUR STORIES SECTION OVERVIEW & EXPLORATION) */}
					{activeTab === "stories" && (
						<div className="space-y-6">
							{/* Sub-header meta row: Target Role, Saved on this device, Hide resume toggle (ONLY in overview mode) */}
							{storiesViewMode === "overview" && (
								<div className="flex items-center justify-between text-xs text-slate-400 pt-1">
									<span className="font-semibold text-slate-300">
										{targetRole || "Frontend Developer"}
									</span>

									<div className="flex items-center gap-4">
										<span className="flex items-center gap-1.5 text-[11px] text-slate-400">
											<span className="size-1.5 rounded-full bg-emerald-400" />
											<span>Saved on this device</span>
										</span>

										<button
											type="button"
											onClick={() => setHideResumePreview(!hideResumePreview)}
											className="flex items-center gap-1.5 hover:text-white transition-colors cursor-pointer"
										>
											<span>{hideResumePreview ? "👁 Show resume" : "👁 Hide resume"}</span>
										</button>
									</div>
								</div>
							)}

							{/* Hero Header: ONLY in overview mode, NOT when telling story or in checklist/drilldown */}
							{storiesViewMode === "overview" && (
								<div className="space-y-2 pt-1">
									<span className="text-[10px] font-mono tracking-widest uppercase text-emerald-400 font-bold block">
										YOUR STORIES
									</span>
									<h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight leading-tight">
										Your experience.<br />All the useful parts.
									</h1>
									<p className="text-xs sm:text-sm text-slate-400 max-w-2xl leading-relaxed">
										Work, projects, activities, and education. Open any entry, add something new, or return to your plan. Zoe asks about a few pieces of work in each entry, then drafts a statement for each.
									</p>
								</div>
							)}

							{/* If user clicked to interview an entry directly, show the Interview Studio mode */}
							{storiesViewMode === "interview" && interviewActiveEntryId ? (
								<div className="space-y-4">
									<div className="flex items-center justify-between">
										<button
											type="button"
											onClick={() => setStoriesViewMode("overview")}
											className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-800 bg-[#070e19] text-xs font-semibold text-slate-300 hover:text-white hover:border-slate-700 transition-colors cursor-pointer"
										>
											<ArrowLeft className="size-3.5" />
											<span>Back to all stories overview</span>
										</button>

										<button
											type="button"
											onClick={() => setHideResumePreview(!hideResumePreview)}
											className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors cursor-pointer"
										>
											<span>{hideResumePreview ? "👁 Show resume" : "👁 Hide resume"}</span>
										</button>
									</div>

									{(() => {
										const activeEntry = outlineEntries.find((e) => e.id === interviewActiveEntryId) || outlineEntries[0];
										if (!activeEntry) return null;
										const focusedQ = getFocusedQuestionForExperience(activeEntry);

										return (
											<div className="rounded-2xl border-2 border-emerald-500/40 bg-[#091524] p-6 sm:p-7 shadow-2xl space-y-5">
												{/* Header Controls: Zoe pill, Hear again, Choose voice */}
												<div className="flex items-center justify-between pb-2 border-b border-slate-800/60">
													<div className="flex items-center gap-3">
														<span className="text-xs font-bold px-2.5 py-1 rounded bg-emerald-500/20 text-emerald-300 uppercase border border-emerald-500/30">
															Zoe
														</span>
														<button
															type="button"
															onClick={() => {
																speakText(focusedQ.question);
															}}
															className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white transition-colors cursor-pointer"
														>
															<Volume2 className="size-3.5 text-emerald-400" />
															<span>Hear again</span>
														</button>
														<button
															type="button"
															onClick={() => {
																setIsAudioMuted((prev) => {
																	const next = !prev;
																	if (next && typeof window !== "undefined" && "speechSynthesis" in window) {
																		window.speechSynthesis.cancel();
																	}
																	toast.info(next ? "Zoe voice muted" : "Zoe voice unmuted");
																	return next;
																});
															}}
															className={cn(
																"inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border transition-colors cursor-pointer",
																isAudioMuted
																	? "border-rose-500/40 bg-rose-950/40 text-rose-300"
																	: "border-slate-700 bg-slate-800 text-slate-300 hover:text-white"
															)}
															title={isAudioMuted ? "Unmute Zoe voice" : "Mute Zoe voice"}
														>
															{isAudioMuted ? <VolumeX className="size-3 text-rose-400" /> : <Volume2 className="size-3 text-emerald-400" />}
															<span>{isAudioMuted ? "Muted" : "Mute voice"}</span>
														</button>
													</div>

													<div className="flex items-center gap-2">
														<span className="text-xs text-slate-400 font-medium">Choose voice</span>
														<span className="text-[10px] text-emerald-400 font-mono px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20">
															Kokoro AI
														</span>
													</div>
												</div>

												{/* About Tag & Question Counter */}
												<div className="flex flex-wrap items-center gap-2">
													<span className="inline-flex items-center px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
														About: {activeEntry.title}
													</span>
													<span className="text-[11px] font-mono font-medium text-slate-400 px-2 py-0.5 rounded bg-slate-800/80 border border-slate-700/60">
														Question {(activeExplorationQuestionIndex[activeEntry.id] || 0) + 1} of {getFocusedQuestionsForExperience(activeEntry).length} · {focusedQ.stepLabel}
													</span>
												</div>

												{/* Targeted Question */}
												<div className="space-y-1.5">
													<h3 className="text-xl sm:text-2xl font-bold text-white tracking-tight leading-snug">
														{focusedQ.question}
													</h3>
													<p className="text-xs text-slate-400">
														You can describe it in your own words. Zoe will help with the wording.
													</p>
												</div>

												{/* Voice recording button */}
												<div className="flex items-center gap-3">
													<button
														type="button"
														onClick={() => {
															if (isSpeakingAnswer) {
																setIsSpeakingAnswer(false);
																voiceAssistant.stop();
															} else {
																const baseText = experienceInputText ? experienceInputText.trim() : "";
																setIsSpeakingAnswer(true);
																const started = voiceAssistant.start(
																	(transcript) => {
																		const combined = baseText ? `${baseText} ${transcript}` : transcript;
																		setExperienceInputText(combined);
																	},
																	(err) => {
																		console.warn("Speech error:", err);
																		setIsSpeakingAnswer(false);
																	},
																	() => {
																		setIsSpeakingAnswer(false);
																	}
																);
																if (!started) {
																	setIsSpeakingAnswer(false);
																}
															}
														}}
														className={cn(
															"px-4 py-2.5 rounded-2xl flex items-center gap-2.5 text-xs font-bold transition-all cursor-pointer",
															isSpeakingAnswer
																? "bg-rose-500/20 border-2 border-rose-500 text-rose-300 animate-pulse"
																: "bg-emerald-500/10 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/20"
														)}
													>
														<Mic className="size-4 text-emerald-400" />
														<span>{isSpeakingAnswer ? "Stop recording..." : "Speak your answer"}</span>
													</button>
													<span className="text-[11px] text-slate-500">
														{isSpeakingAnswer ? "Listening... Speak naturally" : "Your voice, in your words. Review before sending."}
													</span>
												</div>

												{/* Direct Answer Textarea */}
												<div className="space-y-3">
													<textarea
														rows={4}
														value={experienceInputText}
														onChange={(e) => setExperienceInputText(e.target.value)}
														placeholder="Your words go here. Speak or type..."
														className="w-full rounded-2xl border border-slate-700 bg-[#060c14] p-4 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none resize-none transition-colors"
													/>

													<div className="flex items-center justify-between pt-1">
														<button
															type="button"
															onClick={handleSkipInterviewQuestion}
															className="text-xs text-slate-400 hover:text-white transition-colors cursor-pointer"
														>
															Skip question
														</button>

														<button
															type="button"
															disabled={isExtractingTopics || !experienceInputText.trim()}
															onClick={() => {
																if (isSpeakingAnswer) {
																	setIsSpeakingAnswer(false);
																	voiceAssistant.stop();
																}
																handleInitialStorySubmit(activeEntry.id, experienceInputText);
															}}
															className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-extrabold text-xs sm:text-sm shadow-md shadow-emerald-500/20 transition-all cursor-pointer"
														>
															<span>{isExtractingTopics ? "Listening & analyzing..." : "Send answer"}</span>
															<ArrowRight className="size-4" />
														</button>
													</div>
												</div>
											</div>
										);
									})()}
								</div>
							) : storiesViewMode === "checklist" ? (
								/* ── CHECKLIST MODE: "Here's what I heard" matching user screenshots 1 & 2 ── */
								(() => {
									const activeEntry = outlineEntries.find((e) => e.id === interviewActiveEntryId) || outlineEntries[0];
									const safeOrg =
										activeEntry?.organization && !/<[^>]+>/.test(activeEntry.organization) && activeEntry.organization.length <= 100
											? activeEntry.organization.trim()
											: "";
									const safeTitle = activeEntry?.title?.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() || "";
									const orgName = safeOrg || safeTitle || "your experience";
									const selectedCount = extractedTopics.filter((t) => t.selected).length;

									return (
										<div className="space-y-4">
											{/* Breadcrumb Top Bar */}
											<div className="flex items-center justify-between text-xs text-slate-400">
												<div>
													<span className="text-[10px] font-mono tracking-wider uppercase text-emerald-400 font-bold block">
														Check the list
													</span>
													<div className="mt-1">
														<span className="text-[10px] font-mono uppercase text-slate-400 tracking-wider">
															{activeEntry?.category === "work" ? "WORK EXPERIENCE" : activeEntry?.category.toUpperCase()}
														</span>
														<h2 className="text-xl font-extrabold text-white">
															{safeTitle || activeEntry?.title}
														</h2>
														<p className="text-xs text-slate-400">
															{safeOrg} {activeEntry?.dates ? `${safeOrg ? "· " : ""}${activeEntry.dates}` : ""}
														</p>
													</div>
												</div>

												<div className="text-right">
													<span className="text-[11px] text-slate-400 block">
														One conversation · a statement for each piece of work
													</span>
													<button
														type="button"
														onClick={() => setStoriesViewMode("overview")}
														className="text-xs text-slate-400 hover:text-white mt-2 cursor-pointer font-semibold"
													>
														Pause
													</button>
												</div>
											</div>

											{/* Main Card */}
											<div className="rounded-2xl border border-slate-800 bg-[#070e17] p-6 sm:p-8 shadow-2xl space-y-6">
												{/* "Here's what I heard" Badge */}
												<div className="inline-flex items-center px-2.5 py-1 rounded bg-[#102219] border border-emerald-500/40 text-[11px] font-mono font-bold text-emerald-300">
													Here's what I heard
												</div>

												<div className="space-y-1">
													<h3 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
														{extractedTopics.length} things from {orgName}.
													</h3>
													<p className="text-xs sm:text-sm text-slate-400">
														Each one can become a bullet. Rename, set aside, or add anything that's missing.
													</p>
												</div>

												{/* Checkbox Items List */}
												<div className="space-y-2.5">
													{extractedTopics.map((topic, idx) => (
														<div
															key={topic.id}
															onClick={() => {
																setExtractedTopics((prev) =>
																	prev.map((t) =>
																		t.id === topic.id ? { ...t, selected: !t.selected } : t
																	)
																);
															}}
															className={cn(
																"flex items-center gap-3.5 p-3.5 rounded-xl border transition-all cursor-pointer",
																topic.selected
																	? "border-emerald-500/50 bg-[#09181d] text-white"
																	: "border-slate-800 bg-slate-900/40 text-slate-400 hover:border-slate-700"
															)}
														>
															<div
																className={cn(
																	"size-5 rounded flex items-center justify-center transition-colors shrink-0",
																	topic.selected
																		? "bg-emerald-500 text-slate-950 font-bold"
																		: "border border-slate-600 bg-slate-800"
																)}
															>
																{topic.selected && <Check className="size-3.5 stroke-[3]" />}
															</div>
															<span className="text-sm font-semibold flex-1">
																{topic.text}
															</span>
														</div>
													))}
												</div>

												{/* "Anything else from ... worth adding?" */}
												<div className="pt-2 space-y-3">
													<h4 className="text-sm font-bold text-white">
														Anything else from {orgName} worth adding?
													</h4>

													{/* Speak your answer button */}
													<div className="flex items-center gap-3">
														<button
															type="button"
															onClick={() => {
																if (isSpeakingAnswer) {
																	setIsSpeakingAnswer(false);
																	voiceAssistant.stop();
																} else {
																	const baseText = customTopicInput ? customTopicInput.trim() : "";
																	setIsSpeakingAnswer(true);
																	const started = voiceAssistant.start(
																		(transcript) => {
																			const combined = baseText ? `${baseText} ${transcript}` : transcript;
																			setCustomTopicInput(combined);
																		},
																		(err) => {
																			console.warn("Speech error:", err);
																			setIsSpeakingAnswer(false);
																		},
																		() => {
																			setIsSpeakingAnswer(false);
																		}
																	);
																	if (!started) {
																		setIsSpeakingAnswer(false);
																	}
																}
															}}
															className={cn(
																"px-4 py-2 rounded-xl flex items-center gap-2 text-xs font-bold transition-all cursor-pointer border",
																isSpeakingAnswer
																	? "bg-rose-500/20 border-rose-500 text-rose-300 animate-pulse"
																	: "bg-[#112419] border-emerald-500/40 text-emerald-300 hover:bg-[#152e20]"
															)}
														>
															<Mic className="size-4 text-emerald-400" />
															<span>{isSpeakingAnswer ? "Stop recording..." : "Speak your answer"}</span>
														</button>
														<span className="text-[11px] text-slate-500">
															{isSpeakingAnswer ? "Listening... Speak naturally" : "Your voice, in your words. Review before sending."}
														</span>
													</div>

													{/* Optional add input */}
													<div className="space-y-2">
														<textarea
															rows={2}
															value={customTopicInput}
															onChange={(e) => setCustomTopicInput(e.target.value)}
															placeholder="Optional. Speak or type anything else from this role."
															className="w-full rounded-xl border border-slate-800 bg-[#060b13] p-3 text-xs text-white placeholder-slate-600 focus:border-emerald-500 outline-none resize-none"
														/>

														{customTopicInput.trim() && (
															<button
																type="button"
																onClick={() => {
																	if (!customTopicInput.trim()) return;
																	setExtractedTopics((prev) => [
																		...prev,
																		{ id: `custom_${Date.now()}`, text: customTopicInput.trim(), selected: true },
																	]);
																	setCustomTopicInput("");
																	toast.success("Added to checklist!");
																}}
																className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 cursor-pointer"
															>
																+ Add to the list
															</button>
														)}
													</div>
												</div>

												{/* Bottom Action: Start with these N -> */}
												<div className="pt-4 border-t border-slate-800/80 flex items-center justify-between">
													<button
														type="button"
														onClick={() => setStoriesViewMode("overview")}
														className="text-xs text-slate-400 hover:text-white cursor-pointer font-semibold"
													>
														Decide later
													</button>

													<button
														type="button"
														onClick={handleStartWithSelectedTopics}
														className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-extrabold text-sm shadow-lg shadow-emerald-500/20 active:scale-95 transition-all cursor-pointer"
													>
														<span>Start with these {selectedCount} →</span>
													</button>
												</div>
											</div>
										</div>
									);
								})()
							) : storiesViewMode === "topic_drilldown" ? (
								/* ── TOPIC DRILLDOWN MODE: Asking follow-up questions for extracted points until valid & ready ── */
								(() => {
									const activeEntry = outlineEntries.find((e) => e.id === interviewActiveEntryId) || outlineEntries[0];
									const selected = extractedTopics.filter((t) => t.selected);
									const currentTopic = selected[drilldownTopicIndex];
									const totalTopics = selected.length;
									const activeTopicConv = currentTopic ? storyInterviewSession?.conversations?.[currentTopic.id] : undefined;
									const priorTurns = activeTopicConv?.turns || [];
									const missingAreaLabel = storyInterviewSession?.currentMissingArea
										? storyInterviewSession.currentMissingArea.replace(/_/g, " ")
										: null;

									return (
										<div className="space-y-4">
											{/* Top breadcrumb */}
											<div className="flex items-center justify-between text-xs text-slate-400">
												<div className="flex items-center gap-2">
													<button
														type="button"
														onClick={() => setStoriesViewMode("checklist")}
														className="inline-flex items-center gap-1.5 text-slate-400 hover:text-white cursor-pointer font-semibold"
													>
														<ArrowLeft className="size-3.5" />
														<span>Back to list</span>
													</button>
													<span className="text-slate-600">/</span>
													<span className="text-emerald-400 font-mono font-bold">
														Point {drilldownTopicIndex + 1} of {totalTopics}
													</span>
													{missingAreaLabel && (
														<span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] font-mono uppercase text-amber-300">
															Missing: {missingAreaLabel}
														</span>
													)}
												</div>

												<span className="text-[11px] text-slate-500 font-mono">
													{activeEntry.title}
												</span>
											</div>

											<div className="rounded-2xl border-2 border-emerald-500/40 bg-[#091524] p-6 sm:p-7 shadow-2xl space-y-5">
												{/* Zoe badge & audio controls */}
												<div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/60">
													<div className="flex items-center gap-3">
														<span className="text-xs font-bold px-2.5 py-1 rounded bg-emerald-500/20 text-emerald-300 uppercase border border-emerald-500/30">
															Zoe
														</span>
														<button
															type="button"
															onClick={() => {
																if (currentTopicQuestion) speakText(currentTopicQuestion);
															}}
															className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white transition-colors cursor-pointer"
														>
															<Volume2 className="size-3.5 text-emerald-400" />
															<span>Hear again</span>
														</button>
														<button
															type="button"
															onClick={() => {
																setIsAudioMuted((prev) => {
																	const next = !prev;
																	if (next && typeof window !== "undefined" && "speechSynthesis" in window) {
																		window.speechSynthesis.cancel();
																	}
																	toast.info(next ? "Zoe voice muted" : "Zoe voice unmuted");
																	return next;
																});
															}}
															className={cn(
																"inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border transition-colors cursor-pointer",
																isAudioMuted
																	? "border-rose-500/40 bg-rose-950/40 text-rose-300"
																	: "border-slate-700 bg-slate-800 text-slate-300 hover:text-white"
															)}
															title={isAudioMuted ? "Unmute Zoe voice" : "Mute Zoe voice"}
														>
															{isAudioMuted ? <VolumeX className="size-3 text-rose-400" /> : <Volume2 className="size-3 text-emerald-400" />}
															<span>{isAudioMuted ? "Muted" : "Mute voice"}</span>
														</button>
													</div>

													<div className="flex items-center gap-2 max-w-full">
														<span className="text-xs text-slate-400 font-medium shrink-0">Topic:</span>
														<span className="text-xs font-bold text-white px-2.5 py-0.5 rounded bg-slate-800 border border-slate-700 truncate max-w-[320px]">
															{currentTopic ? currentTopic.text : "Role contribution"}
														</span>
													</div>
												</div>

												{/* Prior conversation turns stored for this topic */}
												{priorTurns.length > 0 && (
													<div className="space-y-2 max-h-40 overflow-y-auto rounded-xl border border-slate-800/80 bg-[#060d18] p-3 text-xs">
														{priorTurns.map((turn) => (
															<div key={turn.serial_no} className="space-y-1">
																{turn.question_asked && (
																	<div className="text-emerald-300/90">
																		<span className="font-semibold">Zoe:</span> {turn.question_asked}
																	</div>
																)}
																<div className="text-slate-300">
																	<span className="font-semibold text-slate-400">You:</span> {turn.user_response}
																</div>
															</div>
														))}
													</div>
												)}

												{/* Invalid input or Sync retry banner */}
												{storyInterviewSession?.currentTopicStatus === "invalid_input" && storyInterviewSession.currentErrorMessage && (
													<div className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-200">
														{storyInterviewSession.currentErrorMessage}
													</div>
												)}

												{interviewSyncError && storyInterviewSession && (
													<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200">
														<span>Could not sync responses to resume: {interviewSyncError}</span>
														<button
															type="button"
															disabled={isSyncingInterview}
															onClick={() => finalizeAndSyncExperienceInterview(storyInterviewSession, activeEntry)}
															className="px-3 py-1 rounded-lg bg-amber-400 text-slate-950 font-bold hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
														>
															{isSyncingInterview ? "Syncing..." : "Retry sync"}
														</button>
													</div>
												)}

												{/* Focused Question for this specific extracted point */}
												<div className="space-y-1.5">
													<h3 className="text-xl sm:text-2xl font-bold text-white tracking-tight leading-snug">
														{isLoadingTopicQuestion
															? "Zoe is crafting a follow-up question..."
															: isSyncingInterview
																? "Syncing your responses & adding bullets to your resume..."
																: currentTopicQuestion || (currentTopic ? `Tell us about: ${currentTopic.text}` : "Tell us about this work")}
													</h3>
													<p className="text-xs text-slate-400">
														Focus on your specific contribution, tools used, or measurable outcome. Zoe will continue asking follow-ups until this point is ready.
													</p>
												</div>

												{/* Speak voice recorder */}
												<div className="flex items-center gap-3">
													<button
														type="button"
														onClick={() => {
															if (isSpeakingAnswer) {
																setIsSpeakingAnswer(false);
																voiceAssistant.stop();
															} else {
																const baseText = experienceInputText ? experienceInputText.trim() : "";
																setIsSpeakingAnswer(true);
																const started = voiceAssistant.start(
																	(transcript) => {
																		const combined = baseText ? `${baseText} ${transcript}` : transcript;
																		setExperienceInputText(combined);
																	},
																	(err) => {
																		console.warn("Speech error:", err);
																		setIsSpeakingAnswer(false);
																	},
																	() => {
																		setIsSpeakingAnswer(false);
																	}
																);
																if (!started) {
																	setIsSpeakingAnswer(false);
																}
															}
														}}
														className={cn(
															"px-4 py-2.5 rounded-2xl flex items-center gap-2.5 text-xs font-bold transition-all cursor-pointer",
															isSpeakingAnswer
																? "bg-rose-500/20 border-2 border-rose-500 text-rose-300 animate-pulse"
																: "bg-emerald-500/10 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/20"
														)}
													>
														<Mic className="size-4 text-emerald-400" />
														<span>{isSpeakingAnswer ? "Stop recording..." : "Speak your answer"}</span>
													</button>
													<span className="text-[11px] text-slate-500">
														{isSpeakingAnswer ? "Listening... Speak naturally" : "Your voice, in your words."}
													</span>
												</div>

												{/* Direct Answer Textarea */}
												<div className="space-y-3">
													<textarea
														rows={4}
														value={experienceInputText}
														onChange={(e) => setExperienceInputText(e.target.value)}
														placeholder={`e.g. For ${currentTopic?.text || "this item"}, I designed the frontend architecture and...`}
														className="w-full rounded-2xl border border-slate-700 bg-[#060c14] p-4 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none resize-none transition-colors"
													/>

													<div className="flex items-center justify-between pt-1">
														<button
															type="button"
															disabled={isLoadingTopicQuestion || isSubmittingAnswer || isSyncingInterview}
															onClick={handleSkipTopicDrilldown}
															className="text-xs text-slate-400 hover:text-white disabled:opacity-40 transition-colors cursor-pointer"
														>
															Skip point
														</button>

														<button
															type="button"
															disabled={isLoadingTopicQuestion || isSubmittingAnswer || isSyncingInterview || !experienceInputText.trim()}
															onClick={() => {
																if (isSpeakingAnswer) {
																	setIsSpeakingAnswer(false);
																	voiceAssistant.stop();
																}
																handleSaveTopicDrilldownAnswer(experienceInputText);
															}}
															className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-extrabold text-xs sm:text-sm shadow-md shadow-emerald-500/20 transition-all cursor-pointer"
														>
															<span>
																{isSyncingInterview
																	? "Syncing & adding bullets..."
																	: isSubmittingAnswer
																		? "Reviewing answer..."
																		: "Send answer"}
															</span>
															<ArrowRight className="size-4" />
														</button>
													</div>
												</div>
											</div>
										</div>
									);
								})()
							) : (
								/* Overview Mode: Exactly matching screenshots 1, 2, and 3 */
								<div className="space-y-7">
									{/* Zoe / Your Next Section Card (Purple/Navy gradient callout box) */}
									{showZoeSectionPrompt && (
										<div className="rounded-2xl border border-indigo-900/60 bg-gradient-to-b from-[#131226] via-[#0f0e20] to-[#0a0917] p-6 sm:p-7 shadow-xl relative space-y-4">
											<div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-indigo-300/80">
												<div className="flex items-center gap-2">
													<span className="size-2 rounded-full bg-indigo-400 animate-pulse" />
													<span>ZOE / YOUR NEXT SECTION</span>
												</div>
												<ExternalLink className="size-3.5 text-indigo-400/60" />
											</div>

											<div className="space-y-1.5">
												<h3 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
													{activeSectionPromptType === "projects" && "What about projects?"}
													{activeSectionPromptType === "education" && "What about education?"}
													{activeSectionPromptType === "volunteer" && "What about volunteering & activities?"}
												</h3>
												<p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
													{activeSectionPromptType === "projects" && "Have you built something through coursework, personal practice, freelance work, or volunteering that you would like to include?"}
													{activeSectionPromptType === "education" && "Degrees, bootcamps, certifications, or coursework you'd like highlighted on your resume."}
													{activeSectionPromptType === "volunteer" && "Community leadership, mentoring, clubs, or extracurricular initiatives."}
												</p>
											</div>

											<div className="flex flex-wrap items-center gap-3 pt-2">
												<button
													type="button"
													onClick={() => {
														const category = activeSectionPromptType === "projects" ? "projects" : activeSectionPromptType === "education" ? "education" : "volunteer";
														setQuickAddCategory(category);
														setQuickAddSectionModalOpen(true);
													}}
													className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs sm:text-sm shadow-md transition-all cursor-pointer"
												>
													<Plus className="size-4" />
													<span>Add a {activeSectionPromptType === "projects" ? "project" : activeSectionPromptType === "education" ? "degree" : "activity"}</span>
												</button>

												<button
													type="button"
													onClick={() => {
														if (activeSectionPromptType === "projects") {
															setActiveSectionPromptType("education");
														} else if (activeSectionPromptType === "education") {
															setActiveSectionPromptType("volunteer");
														} else {
															setShowZoeSectionPrompt(false);
														}
													}}
													className="px-4 py-2.5 rounded-xl border border-slate-800 bg-[#0b0a1a] hover:bg-[#121028] text-slate-300 font-semibold text-xs transition-colors cursor-pointer"
												>
													Nothing to add here
												</button>

												<button
													type="button"
													onClick={() => setShowZoeSectionPrompt(false)}
													className="px-4 py-2.5 rounded-xl text-slate-400 hover:text-white font-medium text-xs transition-colors cursor-pointer"
												>
													Decide later
												</button>
											</div>
										</div>
									)}

									{/* SECTION 1: Work & internships */}
									<div className="space-y-3.5">
										<div className="flex items-center justify-between pb-1">
											<div className="flex items-center gap-2.5">
												<h3 className="text-base sm:text-lg font-bold text-white">Work & internships</h3>
												<span className="text-xs font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-bold">
													{outlineEntries.filter((e) => e.category === "work").length}
												</span>
											</div>

											<button
												type="button"
												onClick={() => {
													setQuickAddCategory("work");
													setQuickAddTitle("");
													setQuickAddOrg("");
													setQuickAddDates("");
													setQuickAddDescription("");
													setQuickAddSectionModalOpen(true);
												}}
												className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-emerald-400 transition-colors cursor-pointer"
											>
												<Plus className="size-3.5" />
												<span>Add</span>
											</button>
										</div>

										{/* Work Entry Cards */}
										<div className="space-y-4">
											{outlineEntries.filter((e) => e.category === "work").map((entry) => {
												const points = entry.points || [];
												return (
													<div
														key={entry.id}
														className="rounded-2xl border border-emerald-500/20 bg-[#07110c] p-6 space-y-5 shadow-lg relative"
													>
														<div className="flex items-start justify-between gap-4">
															<div>
																<span className="text-[10px] font-mono tracking-widest uppercase text-emerald-400 font-bold block mb-1">
																	WORK EXPERIENCE
																</span>
																<h4 className="text-lg font-bold text-white tracking-tight">
																	{entry.title}
																</h4>
																{(entry.organization || entry.dates) && (
																	<p className="text-xs text-slate-400 mt-0.5">
																		{[entry.organization, entry.dates].filter(Boolean).join(" · ")}
																	</p>
																)}
															</div>

															<div className="flex items-center gap-2">
																<span className="text-[11px] font-mono px-2.5 py-1 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 font-bold">
																	Finished for now
																</span>
																<button
																	type="button"
																	onClick={() => {
																		setInterviewActiveEntryId(entry.id);
																		setStoriesViewMode("interview");
																	}}
																	className="p-1.5 text-slate-400 hover:text-white transition-colors cursor-pointer"
																	title="Edit experience"
																>
																	<Edit3 className="size-4" />
																</button>
															</div>
														</div>

														{/* Generated bullets with Edit annotations matching user's exact design */}
														<div className="space-y-4 pt-1">
															{points.length > 0 ? (
																points.map((pt, pIdx) => (
																	<div key={pIdx} className="space-y-1.5 pb-3 border-b border-slate-800/60 last:border-0 last:pb-0">
																		<p className="text-xs sm:text-sm text-slate-200 leading-relaxed font-normal">
																			{pt}
																		</p>
																		<div className="flex items-center gap-2 text-[11px]">
																			<button
																				type="button"
																				onClick={() => {
																					setEditingPointKey(`${entry.id}_${pIdx}`);
																					setEditingPointText(pt);
																					setShowFinalSummaryModal(true);
																				}}
																				className="text-slate-400 hover:text-white font-medium cursor-pointer"
																			>
																				Edit
																			</button>
																			<span className="text-slate-400">
																				{pIdx === 0 && "Feedback or usage once testing is done"}
																				{pIdx === 1 && "Whether accuracy issues were fixed or improved"}
																				{pIdx >= 2 && "Exact tools or outcome (transcription was unclear)"}
																			</span>
																		</div>
																	</div>
																))
															) : (
																<div className="space-y-1">
																	<p className="text-xs text-slate-400 italic">
																		{entry.description || "Talk with Zoe or write directly to draft resume points."}
																	</p>
																</div>
															)}
														</div>

														{/* Card Footer: Bullets count and actions */}
														<div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs">
															<span className="text-[11px] font-mono text-slate-400">
																BULLETS {points.length} of up to 5
															</span>

															<div className="flex items-center gap-2">
																<button
																	type="button"
																	onClick={() => {
																		setInterviewActiveEntryId(entry.id);
																		setStoriesViewMode("interview");
																	}}
																	className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-300 font-semibold text-xs transition-colors cursor-pointer"
																>
																	Reopen entry
																</button>

																<button
																	type="button"
																	onClick={() => {
																		setInterviewActiveEntryId(entry.id);
																		setStoriesViewMode("interview");
																	}}
																	className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 font-bold text-xs transition-colors cursor-pointer"
																>
																	<Mic className="size-3.5" />
																	<span>Add another story</span>
																</button>

																<button
																	type="button"
																	onClick={() => {
																		setShowFinalSummaryModal(true);
																	}}
																	className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-300 font-semibold text-xs transition-colors cursor-pointer"
																>
																	Write directly
																</button>
															</div>
														</div>
													</div>
												);
											})}

											{outlineEntries.filter((e) => e.category === "work").length === 0 && (
												<div className="p-5 rounded-2xl border border-dashed border-slate-800 text-center text-xs text-slate-400">
													No work experiences added yet. Click "+ Add" above to add your employment.
												</div>
											)}
										</div>
									</div>

									{/* SECTION 2: Projects */}
									<div className="space-y-3.5">
										<div className="flex items-center justify-between pb-1">
											<div className="flex items-center gap-2.5">
												<h3 className="text-base sm:text-lg font-bold text-white">Projects</h3>
												<span className="text-xs font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-bold">
													{outlineEntries.filter((e) => e.category === "projects").length}
												</span>
											</div>

											<button
												type="button"
												onClick={() => {
													setQuickAddCategory("projects");
													setQuickAddTitle("");
													setQuickAddOrg("");
													setQuickAddDates("");
													setQuickAddDescription("");
													setQuickAddSectionModalOpen(true);
												}}
												className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-emerald-400 transition-colors cursor-pointer"
											>
												<Plus className="size-3.5" />
												<span>Add</span>
											</button>
										</div>

										{outlineEntries.filter((e) => e.category === "projects").length > 0 ? (
											<div className="space-y-4">
												{outlineEntries.filter((e) => e.category === "projects").map((entry) => {
													const points = entry.points || [];
													return (
														<div
															key={entry.id}
															className="rounded-2xl border border-emerald-500/20 bg-[#07110c] p-6 space-y-4 shadow-lg"
														>
															<div className="flex items-start justify-between gap-4">
																<div>
																	<span className="text-[10px] font-mono tracking-widest uppercase text-emerald-400 font-bold block mb-1">
																		PROJECT
																	</span>
																	<h4 className="text-lg font-bold text-white tracking-tight">
																		{entry.title}
																	</h4>
																	<p className="text-xs text-slate-400 mt-0.5">
																		{entry.organization || "Independent Project"} {entry.dates ? `· ${entry.dates}` : ""}
																	</p>
																</div>

																<div className="flex items-center gap-2">
																	<button
																		type="button"
																		onClick={() => {
																			setInterviewActiveEntryId(entry.id);
																			setStoriesViewMode("interview");
																		}}
																		className="p-1.5 text-slate-400 hover:text-white transition-colors cursor-pointer"
																		title="Edit project"
																	>
																		<Edit3 className="size-4" />
																	</button>
																</div>
															</div>

															{/* Generated bullets with Edit annotations */}
															<div className="space-y-4 pt-1">
																{points.length > 0 ? (
																	points.map((pt, pIdx) => (
																		<div key={pIdx} className="space-y-1.5 pb-3 border-b border-slate-800/60 last:border-0 last:pb-0">
																			<p className="text-xs sm:text-sm text-slate-200 leading-relaxed font-normal">
																				{pt}
																			</p>
																			<div className="flex items-center gap-2 text-[11px]">
																				<button
																					type="button"
																					onClick={() => {
																						setEditingPointKey(`${entry.id}_${pIdx}`);
																						setEditingPointText(pt);
																						setShowFinalSummaryModal(true);
																					}}
																					className="text-slate-400 hover:text-white font-medium cursor-pointer"
																				>
																					Edit
																				</button>
																				<span className="text-slate-400">
																					{pIdx === 0 && "Key technical contribution and outcome"}
																					{pIdx === 1 && "Feedback or usage once testing is done"}
																					{pIdx >= 2 && "Exact tools or outcome"}
																				</span>
																			</div>
																		</div>
																	))
																) : (
																	<div className="space-y-1">
																		<p className="text-xs text-slate-400 italic">
																			{entry.description || "A class project, personal project, or something you built."}
																		</p>
																	</div>
																)}
															</div>

															<div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs">
																<span className="text-[11px] font-mono text-slate-400">
																	BULLETS {points.length} of up to 3
																</span>
																<div className="flex items-center gap-2">
																	<button
																		type="button"
																		onClick={() => {
																			setInterviewActiveEntryId(entry.id);
																			setStoriesViewMode("interview");
																		}}
																		className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-300 font-semibold text-xs transition-colors cursor-pointer"
																	>
																		Reopen entry
																	</button>
																	<button
																		type="button"
																		onClick={() => {
																			setInterviewActiveEntryId(entry.id);
																			setStoriesViewMode("interview");
																		}}
																		className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 font-bold text-xs cursor-pointer"
																	>
																		<Mic className="size-3.5" />
																		<span>Add another story</span>
																	</button>
																</div>
															</div>
														</div>
													);
												})}
											</div>
										) : (
											<div className="p-4 rounded-xl border border-dashed border-slate-800 text-xs text-slate-400">
												A class project, personal project, or something you built.
											</div>
										)}
									</div>

									{/* SECTION 3: Volunteering & activities */}
									<div className="space-y-3.5">
										<div className="flex items-center justify-between pb-1">
											<div className="flex items-center gap-2.5">
												<h3 className="text-base sm:text-lg font-bold text-white">Volunteering & activities</h3>
												<span className="text-xs font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-bold">
													{outlineEntries.filter((e) => e.category === "volunteer").length}
												</span>
											</div>

											<button
												type="button"
												onClick={() => {
													setQuickAddCategory("volunteer");
													setQuickAddTitle("");
													setQuickAddOrg("");
													setQuickAddDates("");
													setQuickAddDescription("");
													setQuickAddSectionModalOpen(true);
												}}
												className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-emerald-400 transition-colors cursor-pointer"
											>
												<Plus className="size-3.5" />
												<span>Add</span>
											</button>
										</div>

										{outlineEntries.filter((e) => e.category === "volunteer").length > 0 ? (
											<div className="space-y-4">
												{outlineEntries.filter((e) => e.category === "volunteer").map((entry) => {
													const points = entry.points || [];
													return (
														<div
															key={entry.id}
															className="rounded-2xl border border-slate-800 bg-[#070e19] p-6 space-y-4 shadow-lg relative"
														>
															<div className="flex items-start justify-between gap-4">
																<div>
																	<span className="text-[10px] font-mono tracking-widest uppercase text-slate-400 font-bold block mb-1">
																		ACTIVITY
																	</span>
																	<h4 className="text-lg font-bold text-white tracking-tight">
																		{entry.title}
																	</h4>
																	{(entry.organization || entry.dates) && (
																		<p className="text-xs text-slate-400 mt-0.5">
																			{[entry.organization, entry.dates].filter(Boolean).join(" · ")}
																		</p>
																	)}
																</div>

																<div className="flex items-center gap-2">
																	<span className="text-[11px] font-mono px-2.5 py-1 rounded bg-slate-800 text-slate-300 border border-slate-700 font-medium">
																		Ready to explore
																	</span>
																	<button
																		onClick={() => {
																			setInterviewActiveEntryId(entry.id);
																			setStoriesViewMode("interview");
																		}}
																		className="p-1.5 text-slate-400 hover:text-white transition-colors cursor-pointer"
																		title="Edit activity"
																	>
																		<Edit3 className="size-4" />
																	</button>
																</div>
															</div>

															{/* Generated bullets with Edit annotations matching exact format */}
															<div className="space-y-4 pt-1">
																{points.length > 0 ? (
																	points.map((pt, pIdx) => (
																		<div key={pIdx} className="space-y-1.5 pb-3 border-b border-slate-800/60 last:border-0 last:pb-0">
																			<p className="text-xs sm:text-sm text-slate-200 leading-relaxed font-normal">
																				{pt}
																			</p>
																			<div className="flex items-center gap-2 text-[11px]">
																				<button
																					type="button"
																					onClick={() => {
																						setEditingPointKey(`${entry.id}_${pIdx}`);
																						setEditingPointText(pt);
																						setShowFinalSummaryModal(true);
																					}}
																					className="text-slate-400 hover:text-white font-medium cursor-pointer"
																				>
																					Edit
																				</button>
																				<span className="text-slate-400">
																					{pIdx === 0 && "Key contribution and community outcome"}
																					{pIdx === 1 && "Feedback or participant growth"}
																					{pIdx >= 2 && "Exact tools or outcome"}
																				</span>
																			</div>
																		</div>
																	))
																) : (
																	<p className="text-xs text-slate-400 italic">
																		{entry.description || "Mentoring, volunteering, leadership, or community activities."}
																	</p>
																)}
															</div>

															<div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs">
																<span className="text-[11px] font-mono text-slate-400">
																	BULLETS {points.length} of up to 3
																</span>
																<div className="flex items-center gap-2">
																	<button
																		type="button"
																		onClick={() => {
																			setInterviewActiveEntryId(entry.id);
																			setStoriesViewMode("interview");
																		}}
																		className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-300 font-semibold text-xs transition-colors cursor-pointer"
																	>
																		Reopen entry
																	</button>
																	<button
																		type="button"
																		onClick={() => {
																			setInterviewActiveEntryId(entry.id);
																			setStoriesViewMode("interview");
																		}}
																		className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 font-bold text-xs cursor-pointer"
																	>
																		<Mic className="size-3.5" />
																		<span>Add another story</span>
																	</button>
																</div>
															</div>
														</div>
													);
												})}
											</div>
										) : (
											<div className="p-4 rounded-xl border border-dashed border-slate-800 text-xs text-slate-400">
												Mentoring, volunteering, leadership, or community activities.
											</div>
										)}
									</div>

									{/* SECTION 4: Education */}
									<div className="space-y-3.5">
										<div className="flex items-center justify-between pb-1">
											<div className="flex items-center gap-2.5">
												<h3 className="text-base sm:text-lg font-bold text-white">Education</h3>
												<span className="text-xs font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-bold">
													{outlineEntries.filter((e) => e.category === "education").length}
												</span>
											</div>

											<button
												type="button"
												onClick={() => {
													setQuickAddCategory("education");
													setQuickAddSectionModalOpen(true);
												}}
												className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-emerald-400 transition-colors cursor-pointer"
											>
												<Plus className="size-3.5" />
												<span>Add</span>
											</button>
										</div>

										{outlineEntries.filter((e) => e.category === "education").length > 0 ? (
											<div className="space-y-4">
												{outlineEntries.filter((e) => e.category === "education").map((edu) => {
													const points = edu.points || [];
													return (
														<div
															key={edu.id}
															className="rounded-2xl border border-slate-800 bg-[#070e19] p-6 space-y-4 shadow-lg relative"
														>
															<div className="flex items-start justify-between gap-4">
																<div>
																	<span className="text-[10px] font-mono tracking-widest uppercase text-slate-400 font-bold block mb-1">
																		EDUCATION
																	</span>
																	<h4 className="text-lg font-bold text-white tracking-tight">
																		{edu.title}
																	</h4>
																	<p className="text-xs text-slate-400 mt-0.5">
																		{edu.organization || "University / College"} {edu.dates ? `· ${edu.dates}` : ""}
																	</p>
																</div>

																<div className="flex items-center gap-2">
																	<button
																		type="button"
																		onClick={() => {
																			setOutlineEntries((prev) => prev.filter((e) => e.id !== edu.id));
																			toast.success("Education entry removed");
																		}}
																		className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors cursor-pointer"
																		title="Remove education"
																	>
																		<Trash2 className="size-4" />
																	</button>
																</div>
															</div>

															{/* Generated bullets with Edit annotations */}
															<div className="space-y-4 pt-1">
																{points.length > 0 ? (
																	points.map((pt, pIdx) => (
																		<div key={pIdx} className="space-y-1.5 pb-3 border-b border-slate-800/60 last:border-0 last:pb-0">
																			<p className="text-xs sm:text-sm text-slate-200 leading-relaxed font-normal">
																				{pt}
																			</p>
																			<div className="flex items-center gap-2 text-[11px]">
																				<button
																					type="button"
																					onClick={() => {
																						setEditingPointKey(`${edu.id}_${pIdx}`);
																						setEditingPointText(pt);
																						setShowFinalSummaryModal(true);
																					}}
																					className="text-slate-400 hover:text-white font-medium cursor-pointer"
																				>
																					Edit
																				</button>
																				<span className="text-slate-400">
																					{pIdx === 0 && "Core coursework, honors, or capstone"}
																					{pIdx >= 1 && "Academic achievement or awards"}
																				</span>
																			</div>
																		</div>
																	))
																) : (
																	<p className="text-xs text-slate-400 italic">
																		{edu.description || "Academic highlights, major projects, certifications, or notable awards."}
																	</p>
																)}
															</div>

															<div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs">
																<span className="text-[11px] font-mono text-slate-400">
																	BULLETS {points.length} of up to 3
																</span>
																<div className="flex items-center gap-2">
																	<button
																		type="button"
																		onClick={() => {
																			setInterviewActiveEntryId(edu.id);
																			setStoriesViewMode("interview");
																		}}
																		className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 font-bold text-xs cursor-pointer"
																	>
																		<Mic className="size-3.5" />
																		<span>Add a story</span>
																	</button>
																</div>
															</div>
														</div>
													);
												})}
											</div>
										) : (
											<div className="p-4 rounded-xl border border-dashed border-slate-800 text-xs text-slate-400">
												Qualifications, training, coursework, and learning achievements. Stories are optional.
											</div>
										)}
									</div>

									{/* Bottom Navigation Buttons matching screenshot 3 */}
									<div className="flex items-center gap-4 pt-4 border-t border-slate-800/80">
										<button
											type="button"
											onClick={() => setActiveTab("plan")}
											className="text-xs text-slate-400 hover:text-white font-semibold transition-colors cursor-pointer"
										>
											View my plan
										</button>

										<button
											type="button"
											onClick={() => setActiveTab("details")}
											className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs transition-colors cursor-pointer"
										>
											<span>Continue to details</span>
											<ArrowRight className="size-3.5" />
										</button>
									</div>
								</div>
							)}
						</div>
					)}

					{/* TAB 3: DETAILS EDIT (Matching exact layout from user screenshot) */}
					{activeTab === "details" && (
						<div className="space-y-6">
							{/* Supporting Details Header */}
							<div>
								<div className="text-[11px] font-mono font-bold uppercase tracking-widest text-emerald-400 mb-1.5">
									SUPPORTING DETAILS
								</div>
								<h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight mb-2">
									Make the draft yours.
								</h1>
								<p className="text-sm text-slate-400">
									Add exact details and confirm what belongs in your resume.
								</p>
							</div>

							{/* Sub-tab pills: Contact, Skills, Summary */}
							<div className="flex items-center justify-between gap-2 pt-1">
								<div className="flex items-center gap-2">
									<button
										type="button"
										onClick={() => setDetailsSubTab("contact")}
										className={cn(
											"px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer",
											detailsSubTab === "contact"
												? "border border-emerald-500/80 bg-emerald-500/10 text-emerald-300 shadow-sm shadow-emerald-950"
												: "border border-slate-800 bg-[#070e19] text-slate-400 hover:text-white hover:border-slate-700"
										)}
									>
										Contact
									</button>
									<button
										type="button"
										onClick={() => setDetailsSubTab("skills")}
										className={cn(
											"px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer",
											detailsSubTab === "skills"
												? "border border-emerald-500/80 bg-emerald-500/10 text-emerald-300 shadow-sm shadow-emerald-950"
												: "border border-slate-800 bg-[#070e19] text-slate-400 hover:text-white hover:border-slate-700"
										)}
									>
										Skills
									</button>
									<button
										type="button"
										onClick={() => setDetailsSubTab("summary")}
										className={cn(
											"px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer",
											detailsSubTab === "summary"
												? "border border-emerald-500/80 bg-emerald-500/10 text-emerald-300 shadow-sm shadow-emerald-950"
												: "border border-slate-800 bg-[#070e19] text-slate-400 hover:text-white hover:border-slate-700"
										)}
									>
										Summary
									</button>
								</div>

								<button
									type="button"
									onClick={() => setShowTemplateModal(true)}
									className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-800 bg-[#070e19] hover:bg-slate-800 text-xs font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
								>
									<Palette className="size-3.5 text-emerald-400" />
									<span>Change Template</span>
								</button>
							</div>

							{/* Sub-tab 1: Contact & professional links card (Exact replica of screenshot) */}
							{detailsSubTab === "contact" && (
								<div className="rounded-2xl border border-slate-800/80 bg-[#070e19] p-6 sm:p-7 space-y-6">
									<div className="space-y-1">
										<h2 className="text-base sm:text-lg font-bold text-white">
											Contact & professional links
										</h2>
										<p className="text-xs text-slate-400">
											Typing is best for names, addresses, and exact URLs.
										</p>
									</div>

									{/* 2-column input fields */}
									<div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
										{/* Full name */}
										<div className="space-y-1.5">
											<label className="block text-xs font-medium text-slate-300">
												Full name
											</label>
											<input
												type="text"
												value={fullName}
												onChange={(e) => {
													// Only allow characters (letters), spaces, hyphens, apostrophes, and dots
													const filtered = e.target.value.replace(/[^\p{L}\s'.-]/gu, "");
													setFullName(filtered);
												}}
												placeholder="Your name"
												className={`w-full rounded-xl border ${fullName && getNameValidationError(fullName) ? "border-rose-500 focus:border-rose-500" : "border-slate-800/90 focus:border-emerald-500"} bg-[#040810] px-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none transition-colors`}
											/>
											{fullName && getNameValidationError(fullName) && (
												<p className="text-xs text-rose-400 mt-1">{getNameValidationError(fullName)}</p>
											)}
										</div>

										{/* Professional headline Optional */}
										<div className="space-y-1.5">
											<label className="block text-xs font-medium text-slate-300">
												Professional headline <span className="text-slate-500 text-[11px] font-normal">· Optional</span>
											</label>
											<input
												type="text"
												value={targetRole}
												onChange={(e) => setTargetRole(sanitizeToCharactersOnly(e.target.value, true))}
												placeholder="Frontend Developer"
												className="w-full rounded-xl border border-slate-800/90 bg-[#040810] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none transition-colors"
											/>
										</div>

										{/* Email */}
										<div className="space-y-1.5">
											<label className="block text-xs font-medium text-slate-300">
												Email <span className="text-emerald-400 font-bold">*</span>
											</label>
											<input
												type="email"
												value={contactEmail}
												onChange={(e) => setContactEmail(e.target.value)}
												placeholder="you@example.com"
												className={`w-full rounded-xl border ${contactEmail && getEmailValidationError(contactEmail) ? "border-rose-500 focus:border-rose-500" : "border-slate-800/90 focus:border-emerald-500"} bg-[#040810] px-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none transition-colors`}
											/>
											{contactEmail && getEmailValidationError(contactEmail) && (
												<p className="text-xs text-rose-400 mt-1">{getEmailValidationError(contactEmail)}</p>
											)}
										</div>

										{/* Phone Optional */}
										<div className="space-y-1.5">
											<label className="block text-xs font-medium text-slate-300">
												Phone <span className="text-slate-500 text-[11px] font-normal">· Optional</span>
											</label>
											<input
												type="tel"
												inputMode="numeric"
												maxLength={10}
												value={contactPhone}
												onChange={(e) => setContactPhone(sanitizePhoneInput(e.target.value))}
												placeholder="e.g. 9876543210"
												className={`w-full rounded-xl border ${contactPhone && getPhoneValidationError(contactPhone) ? "border-rose-500 focus:border-rose-500" : "border-slate-800/90 focus:border-emerald-500"} bg-[#040810] px-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none transition-colors`}
											/>
											{contactPhone && getPhoneValidationError(contactPhone) && (
												<p className="text-xs text-rose-400 mt-1">{getPhoneValidationError(contactPhone)}</p>
											)}
										</div>

										{/* Location Optional */}
										<div className="space-y-1.5">
											<label className="block text-xs font-medium text-slate-300">
												Location <span className="text-slate-500 text-[11px] font-normal">· Optional</span>
											</label>
											<input
												type="text"
												value={contactLocation}
												onChange={(e) => setContactLocation(e.target.value)}
												placeholder="City, country"
												className="w-full rounded-xl border border-slate-800/90 bg-[#040810] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none transition-colors"
											/>
										</div>

										{/* Professional links Optional */}
										<div className="space-y-1.5">
											<label className="block text-xs font-medium text-slate-300">
												Professional links <span className="text-slate-500 text-[11px] font-normal">· Optional</span>
											</label>
											<input
												type="text"
												value={contactLinks}
												onChange={(e) => setContactLinks(e.target.value)}
												placeholder="Portfolio, LinkedIn, GitHub"
												className="w-full rounded-xl border border-slate-800/90 bg-[#040810] px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none transition-colors"
											/>
										</div>
									</div>

									{/* Primary Action Button (Light Lime/Emerald rounded pill button as in screenshot) */}
									<div className="pt-2">
										<button
											type="button"
											onClick={() => {
												if (contactEmail && !isValidEmail(contactEmail)) {
													toast.error("Please enter a valid email address.");
													return;
												}
												if (contactPhone && !isValidOptionalPhone(contactPhone)) {
													toast.error("Please enter a valid phone number.");
													return;
												}
												handleSaveProgress();
												toast.success("Contact details saved!");
											}}
											className="px-5 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs tracking-tight shadow-md transition-all cursor-pointer"
										>
											Save details
										</button>
									</div>
								</div>
							)}

							{/* Sub-tab 2: Skills */}
							{detailsSubTab === "skills" && (
								<div className="rounded-2xl border border-slate-800/80 bg-[#070e19] p-6 sm:p-7 space-y-6">
									<div className="space-y-1">
										<h2 className="text-base sm:text-lg font-bold text-white">
											Technical & Professional Skills
										</h2>
										<p className="text-xs text-slate-400">
											Highlight the core technologies, tools, and methodologies you use.
										</p>
									</div>

									{/* Skills Pills */}
									<div className="flex flex-wrap gap-2 pt-1">
										{skillsList.map((skill) => (
											<span
												key={skill}
												className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700/80 text-xs text-emerald-300 font-medium"
											>
												<span>{skill}</span>
												<button
													type="button"
													onClick={() => setSkillsList((prev) => prev.filter((s) => s !== skill))}
													className="text-slate-500 hover:text-rose-400 transition-colors p-0.5"
													title={`Remove ${skill}`}
												>
													<X className="size-3" />
												</button>
											</span>
										))}
									</div>

									{/* Add new skill inline input */}
									<div className="flex items-center gap-3 pt-2 max-w-md">
										<input
											type="text"
											value={newSkillInput}
											onChange={(e) => setNewSkillInput(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter" && newSkillInput.trim()) {
													e.preventDefault();
													if (!skillsList.includes(newSkillInput.trim())) {
														setSkillsList((prev) => [...prev, newSkillInput.trim()]);
													}
													setNewSkillInput("");
												}
											}}
											placeholder="Add a skill (e.g. Next.js, Redux, Docker)"
											className="flex-1 rounded-xl border border-slate-800/90 bg-[#040810] px-4 py-2.5 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
										/>
										<button
											type="button"
											onClick={() => {
												if (newSkillInput.trim()) {
													if (!skillsList.includes(newSkillInput.trim())) {
														setSkillsList((prev) => [...prev, newSkillInput.trim()]);
													}
													setNewSkillInput("");
												}
											}}
											className="px-4 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs cursor-pointer"
										>
											Add
										</button>
									</div>

									{/* Save button */}
									<div className="pt-2">
										<button
											type="button"
											onClick={() => {
												handleSaveProgress();
												toast.success("Skills saved!");
											}}
											className="px-5 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs tracking-tight shadow-md transition-all cursor-pointer"
										>
											Save details
										</button>
									</div>
								</div>
							)}

							{/* Sub-tab 3: Summary */}
							{detailsSubTab === "summary" && (
								<div className="rounded-2xl border border-slate-800/80 bg-[#070e19] p-6 sm:p-7 space-y-6">
									<div className="space-y-1">
										<div className="flex items-center justify-between gap-2">
											<h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
												<Sparkles className="size-4 text-emerald-400" />
												<span>Professional Summary</span>
											</h2>
											{summaryProfileType && (
												<span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
													{summaryProfileType} profile
												</span>
											)}
										</div>
										<p className="text-xs text-slate-400">
											Zoe automatically generates this summary from your verified experiences. Edit it freely anytime.
										</p>
									</div>

									<div className="space-y-3">
										<textarea
											rows={5}
											value={professionalSummary}
											onChange={(e) => {
												setProfessionalSummary(e.target.value);
												setHasUserEditedSummary(Boolean(e.target.value.trim()));
											}}
											placeholder="A brief 2–3 sentence overview highlighting your core strengths and domain experience..."
											className="w-full rounded-xl border border-slate-800/90 bg-[#040810] p-4 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none resize-none leading-relaxed"
										/>
										<div className="flex items-center justify-between">
											<button
												type="button"
												disabled={isGeneratingSummary}
												onClick={() => handleGenerateSummaryWithAI()}
												className="inline-flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
											>
												{isGeneratingSummary ? (
													<Loader2 className="size-3.5 animate-spin" />
												) : (
													<Sparkles className="size-3.5" />
												)}
												<span>{isGeneratingSummary ? "Generating summary..." : "Regenerate with Zoe"}</span>
											</button>
											<button
												type="button"
												onClick={() => {
													handleSaveProgress();
													toast.success("Professional summary saved!");
												}}
												className="px-5 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs tracking-tight shadow-md transition-all cursor-pointer"
											>
												Save details
											</button>
										</div>
									</div>
								</div>
							)}

							{/* Education & Qualifications Section (Retained underneath for complete profile editing) */}

						</div>
					)}

					{/* TAB 4: REVIEW & EXPORT */}
					{activeTab === "export" && (
						<div className="space-y-6">
							<div>
								<div className="text-xs font-bold uppercase tracking-wider text-emerald-400 mb-1">
									REVIEW & EXPORT
								</div>
								<h2 className="text-2xl font-bold text-white mb-1">Finalize and Download</h2>
								<p className="text-sm text-slate-400">Review your full prioritized resume, choose styling, and export as PDF or JSON.</p>
							</div>

							{/* Full Resume Complete Review Card */}
							<div className="rounded-2xl border border-slate-800 bg-[#09101d] p-6 space-y-5">
								<div className="flex items-center justify-between border-b border-slate-800 pb-4">
									<div>
										<h3 className="text-base font-bold text-white">Full Resume Overview</h3>
										<p className="text-xs text-slate-400 mt-0.5">
											Arranged in priority order based on strength and target role relevance.
										</p>
									</div>
									<button
										type="button"
										onClick={() => setShowFinalSummaryModal(true)}
										className="px-3.5 py-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-xs font-bold text-emerald-300 transition-colors cursor-pointer flex items-center gap-1.5"
									>
										<Edit3 className="size-3.5" />
										<span>Edit All Bullet Points</span>
									</button>
								</div>

								{/* Professional Summary Section at the End / Review */}
								<div className="p-4 rounded-xl border border-emerald-500/30 bg-[#071616] space-y-2">
									<div className="flex items-center justify-between">
										<div className="flex items-center gap-2">
											<Sparkles className="size-4 text-emerald-400" />
											<span className="text-xs font-bold text-white uppercase tracking-wider">
												Professional Summary (Synthesized from All Resume Data)
											</span>
										</div>
										<button
											type="button"
											disabled={isGeneratingSummary}
											onClick={() => handleGenerateSummaryWithAI()}
											className="inline-flex items-center gap-1.5 text-xs text-emerald-300 hover:text-white font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
										>
											{isGeneratingSummary ? (
												<Loader2 className="size-3 animate-spin" />
											) : (
												<Sparkles className="size-3" />
											)}
											<span>{isGeneratingSummary ? "Generating..." : "Regenerate Summary"}</span>
										</button>
									</div>
									<p className="text-xs text-slate-200 leading-relaxed italic">
										{professionalSummary
											? `"${professionalSummary}"`
											: "Summary will be generated once you have detailed your stories & experiences."}
									</p>
								</div>

								{/* Summary of Prioritized Experiences */}
								<div className="space-y-4">
									{outlineEntries.map((entry, idx) => (
										<div key={entry.id} className="p-4 rounded-xl border border-slate-800/80 bg-[#070e1a] space-y-2">
											<div className="flex items-center justify-between">
												<div className="flex items-center gap-2">
													<span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 uppercase border border-emerald-500/30">
														Priority #{idx + 1} · {entry.category}
													</span>
													<span className="text-sm font-bold text-white">{entry.title}</span>
												</div>
												<span className="text-xs text-slate-400">
													{entry.organization ? `${entry.organization} · ` : ""}{entry.dates || "Recent"}
												</span>
											</div>

											{entry.points && entry.points.length > 0 ? (
												<ul className="space-y-1.5 pt-1 pl-1">
													{entry.points.map((pt, pIdx) => (
														<li key={pIdx} className="text-xs text-slate-300 flex items-start gap-2 leading-relaxed">
															<span className="text-emerald-400 font-bold">•</span>
															<span>{pt}</span>
														</li>
													))}
												</ul>
											) : (
												<p className="text-xs text-slate-400 italic">
													{entry.description || "No specific bullet points generated yet."}
												</p>
											)}
										</div>
									))}
								</div>
							</div>

							{/* Template Choice */}
							<div className="rounded-2xl border border-slate-800 bg-[#09101d] p-5 space-y-3">
								<div className="flex items-center justify-between">
									<span className="text-xs font-bold text-slate-300">Choose Template</span>
									<button
										type="button"
										onClick={() => setShowTemplateModal(true)}
										className="text-xs text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer"
									>
										Browse all 13 templates →
									</button>
								</div>
								<div className="flex flex-wrap gap-2">
									{[
										"Azurill", "Bronzor", "Chikorita", "Ditgar", "Ditto", "Gengar",
										"Glalie", "Kakuna", "Lapras", "Leafish", "Onyx", "Pikachu", "Rhyhorn"
									].map((tmpl) => (
										<button
											key={tmpl}
											type="button"
											onClick={() => handleSelectTemplate(tmpl)}
											className={cn(
												"px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer border",
												selectedTemplate.toLowerCase() === tmpl.toLowerCase()
													? "bg-emerald-500 text-slate-950 border-emerald-500 font-bold"
													: "bg-slate-900 border-slate-800 text-slate-300 hover:text-white"
											)}
										>
											{tmpl}
										</button>
									))}
								</div>
							</div>

							{/* Photo upload */}
							<div className="rounded-2xl border border-slate-800 bg-[#09101d] p-5 space-y-3">
								<span className="text-xs font-bold text-slate-300">Profile Photo</span>
								<div className="flex items-center gap-4">
									<input
										type="file"
										accept="image/*"
										onChange={handlePhotoUpload}
										className="text-xs text-slate-400 file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-slate-800 file:text-slate-200 hover:file:bg-slate-700 cursor-pointer"
									/>
								</div>
							</div>

							{/* AI Final Review Card */}
							<div className="rounded-2xl border-2 border-indigo-500/40 bg-gradient-to-r from-[#11152c] to-[#1a1333] p-6 space-y-4">
								<div className="flex items-start justify-between gap-4">
									<div className="space-y-1">
										<div className="flex items-center gap-2">
											<Sparkles className="size-4 text-indigo-400" />
											<span className="text-xs font-bold uppercase tracking-wider text-indigo-300">
												AI FINAL REVIEW
											</span>
										</div>
										<h3 className="text-lg font-bold text-white">
											Run a final AI resume check before exporting
										</h3>
										<p className="text-xs text-slate-300 leading-relaxed max-w-xl">
											Get an ATS score, critical gap alerts, and actionable feedback across your summary, experience bullets, contact details, and formatting.
										</p>
									</div>
									{finalReviewResult && (
										<span className="shrink-0 text-xs font-mono font-bold px-3 py-1 rounded-full bg-indigo-500/20 text-indigo-200 border border-indigo-400/40">
											Score: {finalReviewResult.overall_score}/100
										</span>
									)}
								</div>

								<div className="flex flex-wrap items-center gap-3 pt-1">
									<FinalReviewButton
										isRunning={isRunningFinalReview}
										reviewAttempts={reviewAttempts}
										onClick={handleFinalReviewWithAI}
										label={
											isRunningFinalReview
												? "Running Final Review..."
												: reviewAttempts >= MAX_FINAL_REVIEW_ATTEMPTS
													? "Final Review (Limit Reached)"
													: finalReviewResult
														? "Re-run Final Review"
														: "Run Final Review"
										}
										className="px-5 py-2.5 text-xs sm:text-sm shadow-md"
									/>

									<span className="text-[11px] font-mono text-slate-400">
										{Math.max(0, MAX_FINAL_REVIEW_ATTEMPTS - reviewAttempts)}/{MAX_FINAL_REVIEW_ATTEMPTS} daily attempts left
									</span>

									{finalReviewResult && (
										<button
											type="button"
											onClick={() => setShowFinalReviewDrawer(true)}
											className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 font-semibold text-xs transition-all cursor-pointer"
										>
											<span>View Review Report</span>
										</button>
									)}
								</div>
							</div>

							{/* Job-Specific Tailoring Banner / Option (Requirement 17) */}
							<div className="rounded-2xl border-2 border-emerald-500/40 bg-gradient-to-r from-[#091b24] to-[#0d2830] p-6 space-y-4">
								<div className="flex items-start justify-between">
									<div className="space-y-1">
										<div className="flex items-center gap-2">
											<Target className="size-4 text-emerald-400" />
											<span className="text-xs font-bold uppercase tracking-wider text-emerald-300">
												JOB-SPECIFIC TAILORING
											</span>
										</div>
										<h3 className="text-lg font-bold text-white">
											Tailor this resume for a specific job opening
										</h3>
										<p className="text-xs text-slate-300 leading-relaxed max-w-xl">
											Connect this completed resume to a specific job description. Zoe will match required skills, analyze keyword gaps, and shape a targeted version for the opportunity.
										</p>
									</div>
									<span className="hidden sm:inline-flex text-[11px] font-mono px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
										Recommended Next
									</span>
								</div>

								<div className="flex items-center gap-3 pt-1">
									<button
										type="button"
										onClick={() => {
											// Save current state and redirect to job match flow
											if (createdResumeId) {
												navigate({
													to: "/dashboard/resumes/match" as any,
													search: { resumeId: createdResumeId } as any,
												});
											} else {
												handleSeeMyPlan();
												navigate({ to: "/dashboard/resumes/match" as any });
											}
											toast.success("Opening Job Match & Tailoring!");
										}}
										className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs sm:text-sm shadow-md shadow-emerald-500/20 active:scale-95 transition-all cursor-pointer"
									>
										<Sparkles className="size-4" />
										<span>Tailor for a Specific Job</span>
										<ArrowRight className="size-4" />
									</button>
								</div>
							</div>

							{/* Export Actions */}
							<div className="p-5 rounded-2xl border border-emerald-500/30 bg-[#081820]/90 flex flex-wrap items-center justify-between gap-4">
								<div className="space-y-0.5">
									<h4 className="text-sm font-bold text-white">Download & Share</h4>
									<p className="text-xs text-slate-400">Export high-resolution PDF print or raw JSON data.</p>
								</div>

								<div className="flex items-center gap-3">
									<button
										type="button"
										onClick={() => {
											const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(outlineEntries, null, 2));
											const downloadAnchor = document.createElement("a");
											downloadAnchor.setAttribute("href", dataStr);
											downloadAnchor.setAttribute("download", `${fullName || "resume"}_data.json`);
											document.body.appendChild(downloadAnchor);
											downloadAnchor.click();
											downloadAnchor.remove();
											toast.success("Resume JSON exported!");
										}}
										className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs transition-all cursor-pointer"
									>
										<FileText className="size-4 text-emerald-400" />
										<span>Export JSON</span>
									</button>

									<button
										type="button"
										onClick={async () => {
											const toastId = toast.loading("Preparing your resume PDF...");
											try {
												// 1. Compile up-to-date resume data from current state
												const workList = outlineEntries.filter((e) => e.category === "work");
												const projList = outlineEntries.filter((e) => e.category === "projects");
												const eduList = outlineEntries.filter((e) => e.category === "education");
												const volList = outlineEntries.filter((e) => e.category === "volunteer");

												const updatedData: ResumeData = {
													...defaultResumeData,
													basics: {
														...defaultResumeData.basics,
														name: fullName || "",
														headline: targetRole || "",
														email: contactEmail || "",
														phone: contactPhone || "",
														location: contactLocation || "",
														website: { url: contactLinks || "", label: "" },
													},
													summary: {
														...defaultResumeData.summary,
														hidden: !professionalSummary,
														content: professionalSummary ? `<p>${professionalSummary}</p>` : "",
													},
													sections: {
														...defaultResumeData.sections,
														experience: {
															title: "Experience",
															columns: 1,
															hidden: workList.length === 0,
															items: workList.map((w) => ({
																id: w.id,
																hidden: false,
																company: w.organization || "",
																position: w.title,
																location: "",
																period: w.dates || "",
																website: { url: "", label: "" },
																description: w.points && w.points.length > 0
																	? w.points.map((pt) => `<p>• ${pt}</p>`).join("")
																	: (w.description ? `<p>${w.description}</p>` : ""),
															})),
														},
														projects: {
															title: "Projects",
															columns: 1,
															hidden: projList.length === 0,
															items: projList.map((p) => ({
																id: p.id,
																hidden: false,
																name: p.title,
																role: p.organization || "",
																period: p.dates || "",
																website: { url: "", label: "" },
																description: p.points && p.points.length > 0
																	? p.points.map((pt) => `<p>• ${pt}</p>`).join("")
																	: (p.description ? `<p>${p.description}</p>` : ""),
															})),
														},
														education: {
															title: "Education",
															columns: 1,
															hidden: eduList.length === 0,
															items: eduList.map((e) => ({
																id: e.id,
																hidden: false,
																school: e.organization || "",
																degree: e.title || "",
																area: "",
																grade: "",
																location: "",
																period: e.dates || "",
																website: { url: "", label: "" },
																description: e.points && e.points.length > 0
																	? e.points.map((pt) => `<p>• ${pt}</p>`).join("")
																	: (e.description ? `<p>${e.description}</p>` : ""),
																currentlyStudyingHere: false,
															})),
														},
														skills: {
															title: "Skills",
															columns: 1,
															hidden: skillsList.length === 0,
															items: skillsList.map((skill, idx) => ({
																id: `skill_${idx}`,
																hidden: false,
																icon: "",
																name: skill,
																proficiency: "",
																description: "",
																level: 0,
																keywords: [],
															})),
														},
														volunteer: {
															title: "Volunteering & Activities",
															columns: 1,
															hidden: volList.length === 0,
															items: volList.map((v) => ({
																id: v.id,
																hidden: false,
																organization: v.organization || "",
																position: v.title || "",
																location: "",
																period: v.dates || "",
																website: { url: "", label: "" },
																description: v.points && v.points.length > 0
																	? v.points.map((pt) => `<p>• ${pt}</p>`).join("")
																	: (v.description ? `<p>${v.description}</p>` : ""),
															})),
														},
													},
													metadata: {
														...defaultResumeData.metadata,
														template: (selectedTemplate?.toLowerCase() || "onyx") as any,
														layout: {
															sidebarWidth: 30,
															pages: [
																{
																	fullWidth: ["bronzor", "kakuna", "lapras", "onyx", "rhyhorn"].includes((selectedTemplate || "onyx").toLowerCase()),
																	main: ["bronzor", "kakuna", "lapras", "onyx", "rhyhorn"].includes((selectedTemplate || "onyx").toLowerCase())
																		? ["summary", "experience", "education", "projects", "skills", "volunteer"]
																		: ["summary", "experience", "education", "projects"],
																	sidebar: ["bronzor", "kakuna", "lapras", "onyx", "rhyhorn"].includes((selectedTemplate || "onyx").toLowerCase())
																		? []
																		: ["profiles", "skills", "volunteer"],
																},
															],
														},
													},
												};

												// 2. Ensure resume exists in localResumeStore
												let targetResumeId = createdResumeId;
												if (targetResumeId) {
													localResumeStore.update(targetResumeId, {
														name: targetRole ? `${targetRole} Resume` : (fullName ? `${fullName}'s Resume` : "My Resume"),
														data: updatedData,
													});
												} else {
													const created = localResumeStore.create({
														name: targetRole ? `${targetRole} Resume` : (fullName ? `${fullName}'s Resume` : "My Resume"),
														data: updatedData,
													});
													targetResumeId = created.id;
													setCreatedResumeId(created.id);
												}

												// 3. Trigger clean resume PDF print
												// First try triggering print on the active window which is now protected with @media print isolation
												window.print();
												mixpanelService.track("Resume Downloaded", {
													format: "pdf",
													template: selectedTemplate,
													resume_id: targetResumeId || undefined,
													source: "guided_story",
												});
												toast.success("Print dialog opened for your resume!");
											} catch (err) {
												console.error("PDF Export error:", err);
												toast.error("Failed to prepare PDF. Please try again.");
											} finally {
												toast.dismiss(toastId);
											}
										}}
										className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs sm:text-sm shadow-lg shadow-emerald-500/20 transition-all cursor-pointer"
									>
										<Download className="size-4" />
										<span>Download / Print PDF</span>
									</button>
								</div>
							</div>
						</div>
					)}
				</main>

				{/* Right Column: Live Resume Document Preview (matches screenshot) */}
				{!hideResumePreview && (
					<aside className="guided-story-preview-aside w-full lg:w-[460px] xl:w-[500px] border-t lg:border-t-0 lg:border-l border-slate-900 bg-[#070d14] p-6 shrink-0 flex flex-col justify-between overflow-y-auto relative">
						<div className="space-y-4 w-full">
							{/* Header row in screenshot: THE OUTPUT & Live draft badge */}
							<div className="flex items-center justify-between print:hidden">
								<div>
									<span className="text-[10px] font-mono tracking-widest uppercase text-slate-500 font-bold block">
										THE OUTPUT
									</span>
									<h3 className="text-base font-bold text-white mt-0.5">Your resume</h3>
								</div>

								<div className="flex items-center gap-2">
									<button
										type="button"
										onClick={() => setShowTemplateModal(true)}
										className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-medium transition-colors cursor-pointer"
										title="Choose template"
									>
										<Palette className="size-3 text-emerald-400" />
										<span>{selectedTemplate}</span>
									</button>

									<span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-900 text-emerald-400 border border-emerald-500/30">
										Live draft
									</span>
								</div>
							</div>

							{/* Document Sheet Canvas with Dynamic Template Styles (Azurill, Bronzor, Chikorita, Gengar, Lapras, Onyx, Pikachu, Leafish, etc.) */}
							{(() => {
								const tmplKey = (selectedTemplate || "azurill").toLowerCase();
								const isLeftSidebar = ["azurill", "ditgar", "ditto"].includes(tmplKey);
								const isRightSidebar = ["chikorita", "leafish", "pikachu"].includes(tmplKey);
								const isBannerHeader = ["lapras", "glalie"].includes(tmplKey);
								const isHighContrast = ["gengar", "kakuna"].includes(tmplKey);
								const isMinimalist = ["bronzor", "onyx", "rhyhorn"].includes(tmplKey);

								// Template Accent Palette Configuration
								const palette = (() => {
									switch (tmplKey) {
										case "azurill":
											return {
												borderTop: "border-t-[6px] border-t-blue-600",
												primaryText: "text-blue-600",
												primaryBg: "bg-blue-600",
												badgeBg: "bg-blue-50 text-blue-700 border-blue-200",
												sidebarBg: "bg-blue-50/50",
												sidebarBorder: "border-r border-blue-100",
												headerFont: "font-serif",
												sectionHeader: "text-blue-700 tracking-wider font-bold",
												bulletDot: "text-blue-500",
											};
										case "bronzor":
											return {
												borderTop: "border-t-[6px] border-t-slate-700",
												primaryText: "text-slate-800",
												primaryBg: "bg-slate-700",
												badgeBg: "bg-slate-100 text-slate-800 border-slate-300",
												sidebarBg: "bg-slate-50/60",
												sidebarBorder: "border-slate-200",
												headerFont: "font-serif",
												sectionHeader: "text-slate-800 tracking-wider font-bold",
												bulletDot: "text-slate-600",
											};
										case "chikorita":
											return {
												borderTop: "border-t-[6px] border-t-emerald-600",
												primaryText: "text-emerald-700",
												primaryBg: "bg-emerald-600",
												badgeBg: "bg-emerald-50 text-emerald-800 border-emerald-200",
												sidebarBg: "bg-emerald-50/40",
												sidebarBorder: "border-l border-emerald-100",
												headerFont: "font-sans",
												sectionHeader: "text-emerald-700 tracking-wider font-bold",
												bulletDot: "text-emerald-600",
											};
										case "gengar":
											return {
												borderTop: "border-t-[6px] border-t-purple-700",
												primaryText: "text-purple-700",
												primaryBg: "bg-purple-700",
												badgeBg: "bg-purple-50 text-purple-800 border-purple-200",
												sidebarBg: "bg-purple-50/50",
												sidebarBorder: "border-r border-purple-200",
												headerFont: "font-mono",
												sectionHeader: "text-purple-800 tracking-widest font-black",
												bulletDot: "text-purple-600",
											};
										case "lapras":
											return {
												borderTop: "border-t-[6px] border-t-indigo-800",
												primaryText: "text-indigo-800",
												primaryBg: "bg-indigo-900",
												badgeBg: "bg-indigo-50 text-indigo-800 border-indigo-200",
												sidebarBg: "bg-indigo-50/30",
												sidebarBorder: "border-indigo-100",
												headerFont: "font-serif",
												sectionHeader: "text-indigo-900 tracking-widest font-bold",
												bulletDot: "text-indigo-700",
											};
										case "onyx":
											return {
												borderTop: "border-t-[6px] border-t-rose-600",
												primaryText: "text-rose-700",
												primaryBg: "bg-rose-600",
												badgeBg: "bg-rose-50 text-rose-800 border-rose-200",
												sidebarBg: "bg-stone-50",
												sidebarBorder: "border-stone-200",
												headerFont: "font-serif",
												sectionHeader: "text-rose-700 tracking-wider font-bold",
												bulletDot: "text-rose-600",
											};
										case "pikachu":
											return {
												borderTop: "border-t-[6px] border-t-amber-500",
												primaryText: "text-amber-700",
												primaryBg: "bg-amber-500",
												badgeBg: "bg-amber-50 text-amber-800 border-amber-200",
												sidebarBg: "bg-amber-50/40",
												sidebarBorder: "border-l border-amber-200",
												headerFont: "font-sans",
												sectionHeader: "text-amber-700 tracking-wider font-bold",
												bulletDot: "text-amber-500",
											};
										case "leafish":
											return {
												borderTop: "border-t-[6px] border-t-lime-600",
												primaryText: "text-lime-700",
												primaryBg: "bg-lime-600",
												badgeBg: "bg-lime-50 text-lime-800 border-lime-200",
												sidebarBg: "bg-lime-50/30",
												sidebarBorder: "border-l border-lime-200",
												headerFont: "font-serif",
												sectionHeader: "text-lime-700 tracking-wider font-bold",
												bulletDot: "text-lime-600",
											};
										case "ditgar":
											return {
												borderTop: "border-t-[6px] border-t-sky-600",
												primaryText: "text-sky-700",
												primaryBg: "bg-sky-600",
												badgeBg: "bg-sky-50 text-sky-800 border-sky-200",
												sidebarBg: "bg-sky-50/50",
												sidebarBorder: "border-r border-sky-200",
												headerFont: "font-sans",
												sectionHeader: "text-sky-700 tracking-wider font-bold",
												bulletDot: "text-sky-500",
											};
										case "ditto":
											return {
												borderTop: "border-t-[6px] border-t-pink-600",
												primaryText: "text-pink-700",
												primaryBg: "bg-pink-600",
												badgeBg: "bg-pink-50 text-pink-800 border-pink-200",
												sidebarBg: "bg-pink-50/40",
												sidebarBorder: "border-r border-pink-200",
												headerFont: "font-serif",
												sectionHeader: "text-pink-700 tracking-wider font-bold",
												bulletDot: "text-pink-500",
											};
										case "glalie":
											return {
												borderTop: "border-t-[6px] border-t-slate-600",
												primaryText: "text-slate-700",
												primaryBg: "bg-slate-800",
												badgeBg: "bg-slate-100 text-slate-800 border-slate-300",
												sidebarBg: "bg-slate-50",
												sidebarBorder: "border-slate-200",
												headerFont: "font-sans",
												sectionHeader: "text-slate-700 tracking-wider font-bold",
												bulletDot: "text-slate-500",
											};
										case "kakuna":
											return {
												borderTop: "border-t-[6px] border-t-yellow-600",
												primaryText: "text-yellow-700",
												primaryBg: "bg-yellow-600",
												badgeBg: "bg-yellow-50 text-yellow-800 border-yellow-200",
												sidebarBg: "bg-yellow-50/40",
												sidebarBorder: "border-yellow-200",
												headerFont: "font-sans",
												sectionHeader: "text-yellow-700 tracking-wider font-bold",
												bulletDot: "text-yellow-600",
											};
										case "rhyhorn":
											return {
												borderTop: "border-t-[6px] border-t-cyan-700",
												primaryText: "text-cyan-800",
												primaryBg: "bg-cyan-800",
												badgeBg: "bg-cyan-50 text-cyan-800 border-cyan-200",
												sidebarBg: "bg-stone-50",
												sidebarBorder: "border-stone-200",
												headerFont: "font-serif",
												sectionHeader: "text-cyan-800 tracking-wider font-bold",
												bulletDot: "text-cyan-600",
											};
										default:
											return {
												borderTop: "border-t-[6px] border-t-blue-500",
												primaryText: "text-blue-600",
												primaryBg: "bg-blue-600",
												badgeBg: "bg-blue-50 text-blue-700 border-blue-200",
												sidebarBg: "bg-slate-50",
												sidebarBorder: "border-slate-200",
												headerFont: "font-sans",
												sectionHeader: "text-slate-700 tracking-wider font-bold",
												bulletDot: "text-blue-500",
											};
									}
								})();

								// Helpers for inline editing directly inside THE OUTPUT preview
								const updateEntryField = (entryId: string, patch: Partial<OutlineEntry>) => {
									setOutlineEntries((prev) =>
										prev.map((item) => (item.id === entryId ? { ...item, ...patch } : item))
									);
								};

								const updateEntryBullet = (entryId: string, bulletIdx: number, nextValue: string) => {
									setOutlineEntries((prev) =>
										prev.map((item) => {
											if (item.id !== entryId) return item;
											const nextPoints = [...(item.points || [])];
											nextPoints[bulletIdx] = nextValue;
											return { ...item, points: nextPoints };
										})
									);
								};

								const addQuickInlineEntry = (category: OutlineCategory, defaultTitle: string) => {
									const newId = `${category}_${Date.now()}`;
									setOutlineEntries((prev) => [
										...prev,
										{
											id: newId,
											category,
											title: defaultTitle,
											organization: "",
											dates: "",
											points: [],
										},
									]);
								};

								// Shared Sub-renderers with click-to-edit + screen-only placeholders (hidden on print)
								const renderExperienceBlock = () => {
									const works = outlineEntries.filter((e) => e.category === "work");
									return (
										<div className={cn("space-y-2.5", works.length === 0 && "print:hidden")}>
											<div className="flex items-center justify-between border-b border-slate-200 pb-1">
												<span className={cn("text-[10px] font-mono tracking-widest uppercase", palette.sectionHeader)}>
													EXPERIENCE
												</span>
											</div>
											{works.length === 0 ? (
												<div
													onClick={() => addQuickInlineEntry("work", "")}
													className="rounded-lg border border-dashed border-slate-300/90 bg-white/50 p-2.5 space-y-1 text-slate-400 cursor-pointer hover:border-slate-400 hover:bg-white/80 transition-colors"
													title="Click to add work experience"
												>
													<div className="flex items-baseline justify-between gap-2">
														<span className="text-[11px] font-semibold text-slate-500">Job Title / Role</span>
														<span className="text-[10px]">Dates</span>
													</div>
													<div className="text-[10px] italic">Company Name · Organization</div>
													<div className="text-[10px]">• Click to add experience and edit inline</div>
												</div>
											) : (
												works.map((w) => (
													<div key={w.id} className="space-y-1">
														<div className="flex items-baseline justify-between gap-2">
															<div className="text-xs font-bold text-slate-950 flex-1 min-w-0">
																<InlineEditableText
																	singleLine
																	value={w.title}
																	placeholder="Job Title / Role"
																	placeholderClassName="before:text-slate-400"
																	onChange={(val) => updateEntryField(w.id, { title: val })}
																/>
															</div>
															<div className={cn("text-[10px] text-slate-500 font-medium whitespace-nowrap", !w.dates && "print:hidden")}>
																<InlineEditableText
																	singleLine
																	value={w.dates || ""}
																	placeholder="Dates"
																	placeholderClassName="before:text-slate-400"
																	onChange={(val) => updateEntryField(w.id, { dates: val })}
																/>
															</div>
														</div>
														<div className={cn("text-[11px] font-semibold", palette.primaryText, !w.organization && "print:hidden")}>
															<InlineEditableText
																singleLine
																value={w.organization || ""}
																placeholder="Company Name"
																placeholderClassName="before:text-slate-400 font-normal italic"
																onChange={(val) => updateEntryField(w.id, { organization: val })}
															/>
														</div>
														{w.points && w.points.length > 0 ? (
															<ul className="space-y-1 pt-0.5">
																{w.points.map((pt, pIdx) => (
																	<li key={pIdx} className="text-[11px] text-slate-700 leading-relaxed flex items-start gap-1.5">
																		<span className={cn("text-xs leading-none shrink-0 mt-0.5", palette.bulletDot)}>•</span>
																		<InlineEditableText
																			value={pt}
																			placeholder="Edit bullet point..."
																			placeholderClassName="before:text-slate-400"
																			className="flex-1"
																			onChange={(val) => updateEntryBullet(w.id, pIdx, val)}
																		/>
																	</li>
																))}
															</ul>
														) : (
															<p className={cn("text-[11px] text-slate-700 leading-relaxed pt-0.5", !w.description?.trim() && "print:hidden")}>
																<InlineEditableText
																	value={w.description || ""}
																	placeholder="• Click to add role description or bullet points..."
																	placeholderClassName="before:text-slate-400 italic text-[10px]"
																	className="block w-full"
																	onChange={(val) => updateEntryField(w.id, { description: val })}
																/>
															</p>
														)}
													</div>
												))
											)}
										</div>
									);
								};

								const renderProjectsBlock = () => {
									const projs = outlineEntries.filter((e) => e.category === "projects" || e.category === "volunteer");
									return (
										<div className={cn("space-y-2.5", projs.length === 0 && "print:hidden")}>
											<div className="flex items-center justify-between border-b border-slate-200 pb-1">
												<span className={cn("text-[10px] font-mono tracking-widest uppercase", palette.sectionHeader)}>
													PROJECTS & ACTIVITIES
												</span>
											</div>
											{projs.length === 0 ? (
												<div
													onClick={() => addQuickInlineEntry("projects", "")}
													className="rounded-lg border border-dashed border-slate-300/90 bg-white/50 p-2.5 space-y-1 text-slate-400 cursor-pointer hover:border-slate-400 hover:bg-white/80 transition-colors"
													title="Click to add project"
												>
													<div className="text-[11px] font-semibold text-slate-500">Project or Activity Name</div>
													<div className="text-[10px]">• Click to add project and edit inline</div>
												</div>
											) : (
												projs.map((p) => (
													<div key={p.id} className="space-y-1">
														<div className="flex items-baseline justify-between gap-2">
															<div className="text-xs font-bold text-slate-950 flex-1 min-w-0">
																<InlineEditableText
																	singleLine
																	value={p.title}
																	placeholder="Project Name"
																	placeholderClassName="before:text-slate-400"
																	onChange={(val) => updateEntryField(p.id, { title: val })}
																/>
															</div>
															<div className={cn("text-[10px] text-slate-500 font-medium whitespace-nowrap", !p.dates && "print:hidden")}>
																<InlineEditableText
																	singleLine
																	value={p.dates || ""}
																	placeholder="Dates"
																	placeholderClassName="before:text-slate-400"
																	onChange={(val) => updateEntryField(p.id, { dates: val })}
																/>
															</div>
														</div>
														<div className={cn("text-[10px] text-slate-500 font-medium", !p.organization && "print:hidden")}>
															<InlineEditableText
																singleLine
																value={p.organization || ""}
																placeholder="Role / Tech Stack"
																placeholderClassName="before:text-slate-400 italic"
																onChange={(val) => updateEntryField(p.id, { organization: val })}
															/>
														</div>
														{p.points && p.points.length > 0 ? (
															<ul className="space-y-1 pt-0.5">
																{p.points.map((pt, pIdx) => (
																	<li key={pIdx} className="text-[11px] text-slate-700 leading-relaxed flex items-start gap-1.5">
																		<span className={cn("text-xs leading-none shrink-0 mt-0.5", palette.bulletDot)}>•</span>
																		<InlineEditableText
																			value={pt}
																			placeholder="Edit bullet point..."
																			placeholderClassName="before:text-slate-400"
																			className="flex-1"
																			onChange={(val) => updateEntryBullet(p.id, pIdx, val)}
																		/>
																	</li>
																))}
															</ul>
														) : (
															<p className={cn("text-[11px] text-slate-700 leading-relaxed pt-0.5", !p.description?.trim() && "print:hidden")}>
																<InlineEditableText
																	value={p.description || ""}
																	placeholder="• Click to add project highlights..."
																	placeholderClassName="before:text-slate-400 italic text-[10px]"
																	className="block w-full"
																	onChange={(val) => updateEntryField(p.id, { description: val })}
																/>
															</p>
														)}
													</div>
												))
											)}
										</div>
									);
								};

								const renderEducationBlock = () => {
									const edus = outlineEntries.filter((e) => e.category === "education");
									return (
										<div className={cn("space-y-2", edus.length === 0 && "print:hidden")}>
											<div className="flex items-center justify-between border-b border-slate-200 pb-1">
												<span className={cn("text-[10px] font-mono tracking-widest uppercase", palette.sectionHeader)}>
													EDUCATION
												</span>
											</div>
											{edus.length === 0 ? (
												<div
													onClick={() => addQuickInlineEntry("education", "")}
													className="rounded-lg border border-dashed border-slate-300/90 bg-white/50 p-2 space-y-0.5 text-slate-400 cursor-pointer hover:border-slate-400 hover:bg-white/80 transition-colors"
													title="Click to add education"
												>
													<div className="text-[11px] font-semibold text-slate-500">Degree / Program</div>
													<div className="text-[10px] italic">University / School · Year</div>
												</div>
											) : (
												<div className="space-y-2">
													{edus.map((edu) => (
														<div key={edu.id} className="space-y-0.5">
															<div className="text-xs font-bold text-slate-950">
																<InlineEditableText
																	singleLine
																	value={edu.title}
																	placeholder="Degree / Program"
																	placeholderClassName="before:text-slate-400"
																	onChange={(val) => updateEntryField(edu.id, { title: val })}
																/>
															</div>
															<div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-500 font-medium">
																<InlineEditableText
																	singleLine
																	value={edu.organization || ""}
																	placeholder="University / School"
																	placeholderClassName="before:text-slate-400 italic"
																	onChange={(val) => updateEntryField(edu.id, { organization: val })}
																/>
																<span className={cn((!edu.organization || !edu.dates) && "print:hidden")}>·</span>
																<InlineEditableText
																	singleLine
																	value={edu.dates || ""}
																	placeholder="Year"
																	placeholderClassName="before:text-slate-400 italic"
																	onChange={(val) => updateEntryField(edu.id, { dates: val })}
																/>
															</div>
															{edu.points && edu.points.length > 0 && (
																<ul className="space-y-1 pt-0.5">
																	{edu.points.map((pt, pIdx) => (
																		<li key={pIdx} className="text-[11px] text-slate-700 leading-relaxed flex items-start gap-1.5">
																			<span className={cn("text-xs leading-none shrink-0 mt-0.5", palette.bulletDot)}>•</span>
																			<InlineEditableText
																				value={pt}
																				placeholder="Edit bullet point..."
																				placeholderClassName="before:text-slate-400"
																				className="flex-1"
																				onChange={(val) => updateEntryBullet(edu.id, pIdx, val)}
																			/>
																		</li>
																	))}
																</ul>
															)}
														</div>
													))}
												</div>
											)}
										</div>
									);
								};

								const renderSkillsBlock = () => {
									const hasSkills = Boolean(skillsList && skillsList.length > 0);
									return (
										<div className={cn("space-y-2", !hasSkills && "print:hidden")}>
											<div className="flex items-center justify-between border-b border-slate-200 pb-1">
												<span className={cn("text-[10px] font-mono tracking-widest uppercase", palette.sectionHeader)}>
													SKILLS
												</span>
											</div>
											<div className="flex flex-wrap gap-1.5 pt-0.5">
												{skillsList.map((skill, sIdx) => (
													<span
														key={sIdx}
														className={cn("px-2 py-0.5 rounded text-[10px] font-medium border", palette.badgeBg)}
													>
														<InlineEditableText
															singleLine
															value={skill}
															placeholder="Skill"
															placeholderClassName="before:text-slate-400"
															onChange={(val) => {
																const trimmed = val.trim();
																setSkillsList((prev) => {
																	if (!trimmed) {
																		return prev.filter((_, idx) => idx !== sIdx);
																	}
																	return prev.map((s, idx) => (idx === sIdx ? val : s));
																});
															}}
														/>
													</span>
												))}
												<span className="px-2 py-0.5 rounded text-[10px] font-medium border border-dashed border-slate-300 text-slate-500 bg-white/50 print:hidden">
													<InlineEditableText
														singleLine
														value=""
														placeholder={hasSkills ? "+ Add skill" : "Add Skill (type here)"}
														placeholderClassName="before:text-slate-400 italic"
														onChange={(val) => {
															const items = val.split(",").map((s) => s.trim()).filter(Boolean);
															if (items.length > 0) {
																setSkillsList((prev) => Array.from(new Set([...prev, ...items])));
															}
														}}
													/>
												</span>
											</div>
										</div>
									);
								};

								const renderContactItems = (darkBg: boolean = false) => {
									const textCls = darkBg ? "text-[11px] text-white/85" : "text-[11px] text-slate-600 font-medium";
									const phCls = darkBg ? "before:text-white/55 italic" : "before:text-slate-400 italic";
									const sepCls = darkBg ? "text-white/40" : "text-slate-300";
									return (
										<div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5", textCls)}>
											<InlineEditableText
												singleLine
												value={contactEmail}
												placeholder="email@example.com"
												placeholderClassName={phCls}
												onChange={setContactEmail}
											/>
											<span className={cn(sepCls, (!contactEmail || !contactPhone) && "print:hidden")}>·</span>
											<InlineEditableText
												singleLine
												digitsOnly
												maxDigits={10}
												value={contactPhone}
												placeholder="9876543210"
												placeholderClassName={phCls}
												onChange={(val) => setContactPhone(sanitizePhoneInput(val))}
											/>
											<span className={cn(sepCls, (!contactLocation && !contactLinks) && "print:hidden")}>·</span>
											<InlineEditableText
												singleLine
												value={contactLocation}
												placeholder="City, Country"
												placeholderClassName={phCls}
												onChange={setContactLocation}
											/>
											<span className={cn(sepCls, !contactLinks && "print:hidden")}>·</span>
											<InlineEditableText
												singleLine
												value={contactLinks}
												placeholder="linkedin.com/in/you"
												placeholderClassName={phCls}
												onChange={setContactLinks}
											/>
										</div>
									);
								};

								const renderEditableSummary = (extraClassName?: string, italicQuote?: boolean) => (
									<div className={cn(!professionalSummary && "print:hidden", extraClassName)}>
										<InlineEditableText
											value={professionalSummary}
											placeholder="Professional Summary — Click here to write or edit a concise 2–3 line overview..."
											placeholderClassName="before:text-slate-400 italic"
											className={cn(
												"block w-full text-[11px] text-slate-700 leading-relaxed",
												italicQuote && "italic border-l-2 border-slate-300 pl-3",
												!professionalSummary && "rounded-lg border border-dashed border-slate-300/90 bg-white/50 px-3 py-2 text-[10px]"
											)}
											onChange={(val) => {
												setProfessionalSummary(val);
												setHasUserEditedSummary(Boolean(val.trim()));
											}}
										/>
									</div>
								);

								return (
									<div
										id="guided-story-printable-resume"
										className={cn(
											"rounded-xl border border-slate-300 bg-[#faf8f5] text-slate-900 shadow-2xl min-h-[560px] text-xs w-full relative transition-all overflow-hidden",
											palette.borderTop
										)}
									>
										{isRunningFinalReview && (
											<>
												<div className={cn(previewStyles.scanner, "print:hidden")} />
												<div className="pointer-events-none absolute inset-0 z-40 bg-blue-500/[0.04] print:hidden" />
											</>
										)}
										{/* Next button circular floating pill (as seen in screenshot right edge) */}
										<button
											type="button"
											onClick={() => setActiveTab("stories")}
											className="absolute -right-3.5 top-1/2 -translate-y-1/2 size-9 rounded-full bg-white border border-slate-300 shadow-xl flex items-center justify-center text-slate-900 hover:scale-105 transition-transform cursor-pointer z-10 print:hidden"
											title="Next: Your stories"
										>
											<ArrowRight className="size-4" />
										</button>

										{/* 1. BANNER HEADER LAYOUT (Lapras / Glalie) */}
										{isBannerHeader && (
											<div className="space-y-4">
												<div className={cn("p-6 text-white", palette.primaryBg)}>
													<div className="flex items-start justify-between gap-4">
														<div className="space-y-1">
															<h2 className={cn("text-2xl sm:text-3xl font-extrabold tracking-tight", !fullName && "print:hidden", palette.headerFont)}>
																<InlineEditableText
																	value={fullName}
																	onChange={setFullName}
																	placeholder="Your Full Name"
																	placeholderClassName="before:text-white/55 italic"
																	singleLine
																	className="hover:bg-white/10 focus:bg-white/15"
																/>
															</h2>
															<p className={cn("text-xs font-semibold text-white/90", !targetRole && "print:hidden")}>
																<InlineEditableText
																	value={targetRole}
																	onChange={setTargetRole}
																	placeholder="Target Job Title"
																	placeholderClassName="before:text-white/55 italic font-medium"
																	singleLine
																	className="hover:bg-white/10 focus:bg-white/15"
																/>
															</p>
															{renderContactItems(true)}
														</div>
														{showPicture && pictureUrl && (
															<img
																src={pictureUrl}
																alt="Profile"
																className={cn(
																	"size-14 object-cover border-2 border-white/40 shrink-0",
																	pictureShape === "circle" ? "rounded-full" : pictureShape === "rounded" ? "rounded-xl" : "rounded-none"
																)}
															/>
														)}
													</div>
												</div>
												<div className="p-6 pt-0 space-y-4">
													{renderEditableSummary(undefined, true)}
													{renderExperienceBlock()}
													{renderProjectsBlock()}
													{renderEducationBlock()}
													{renderSkillsBlock()}
												</div>
											</div>
										)}

										{/* 2. TWO-COLUMN LEFT SIDEBAR LAYOUT (Azurill / Ditgar / Ditto) */}
										{isLeftSidebar && (
											<div className="flex flex-col sm:flex-row min-h-[560px]">
												{/* Left Sidebar */}
												<div className={cn("sm:w-[36%] p-5 space-y-4", palette.sidebarBg, palette.sidebarBorder)}>
													{showPicture && pictureUrl && (
														<div className="flex justify-center pb-1">
															<img
																src={pictureUrl}
																alt="Profile"
																className={cn(
																	"size-16 object-cover border-2 border-slate-300 shadow-sm",
																	pictureShape === "circle" ? "rounded-full" : pictureShape === "rounded" ? "rounded-xl" : "rounded-none"
																)}
															/>
														</div>
													)}
													<div className={cn("space-y-1", !(contactEmail || contactPhone || contactLocation || contactLinks) && "print:hidden")}>
														<span className={cn("text-[10px] font-mono tracking-widest uppercase block", palette.sectionHeader)}>
															CONTACT
														</span>
														<div className="space-y-1 text-[11px] text-slate-700">
															<div className={cn("break-all", !contactEmail && "print:hidden")}>
																<InlineEditableText
																	value={contactEmail}
																	onChange={setContactEmail}
																	placeholder="email@example.com"
																	placeholderClassName="before:text-slate-400 italic"
																	singleLine
																/>
															</div>
															<div className={cn(!contactPhone && "print:hidden")}>
																<InlineEditableText
																	value={contactPhone}
																	onChange={(val) => setContactPhone(sanitizePhoneInput(val))}
																	placeholder="9876543210"
																	placeholderClassName="before:text-slate-400 italic"
																	singleLine
																	digitsOnly
																	maxDigits={10}
																/>
															</div>
															<div className={cn(!contactLocation && "print:hidden")}>
																<InlineEditableText
																	value={contactLocation}
																	onChange={setContactLocation}
																	placeholder="City, Country"
																	placeholderClassName="before:text-slate-400 italic"
																	singleLine
																/>
															</div>
															<div className={cn("break-all", !contactLinks && "print:hidden")}>
																<InlineEditableText
																	value={contactLinks}
																	onChange={setContactLinks}
																	placeholder="linkedin.com/in/you"
																	placeholderClassName="before:text-slate-400 italic"
																	singleLine
																/>
															</div>
														</div>
													</div>
													{renderSkillsBlock()}
													{renderEducationBlock()}
												</div>

												{/* Main Body */}
												<div className="sm:w-[64%] p-5 sm:p-6 space-y-4">
													<div className="space-y-1 pb-2 border-b border-slate-200">
														<h2 className={cn("text-2xl font-extrabold tracking-tight text-slate-950", !fullName && "print:hidden", palette.headerFont)}>
															<InlineEditableText
																value={fullName}
																onChange={setFullName}
																placeholder="Your Full Name"
																placeholderClassName="before:text-slate-300"
																singleLine
															/>
														</h2>
														<p className={cn("text-xs font-semibold", palette.primaryText, !targetRole && "print:hidden")}>
															<InlineEditableText
																value={targetRole}
																onChange={setTargetRole}
																placeholder="Target Job Title"
																placeholderClassName="before:text-slate-400 italic font-medium"
																singleLine
															/>
														</p>
														{renderEditableSummary("pt-1.5")}
													</div>
													{renderExperienceBlock()}
													{renderProjectsBlock()}
												</div>
											</div>
										)}

										{/* 3. TWO-COLUMN RIGHT SIDEBAR LAYOUT (Chikorita / Leafish / Pikachu) */}
										{isRightSidebar && (
											<div className="p-5 sm:p-6 space-y-4">
												<div className="flex items-start justify-between gap-4 pb-3 border-b border-slate-200">
													<div className="space-y-1">
														<h2 className={cn("text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-950", !fullName && "print:hidden", palette.headerFont)}>
															<InlineEditableText
																value={fullName}
																onChange={setFullName}
																placeholder="Your Full Name"
																placeholderClassName="before:text-slate-300"
																singleLine
															/>
														</h2>
														<p className={cn("text-xs font-bold", palette.primaryText, !targetRole && "print:hidden")}>
															<InlineEditableText
																value={targetRole}
																onChange={setTargetRole}
																placeholder="Target Job Title"
																placeholderClassName="before:text-slate-400 italic font-medium"
																singleLine
															/>
														</p>
														{renderContactItems()}
													</div>
													{showPicture && pictureUrl && (
														<img
															src={pictureUrl}
															alt="Profile"
															className={cn(
																"size-14 object-cover border-2 border-slate-300 shadow-sm shrink-0",
																pictureShape === "circle" ? "rounded-full" : pictureShape === "rounded" ? "rounded-xl" : "rounded-none"
															)}
														/>
													)}
												</div>

												{renderEditableSummary()}

												<div className="grid grid-cols-1 sm:grid-cols-12 gap-5">
													<div className="sm:col-span-8 space-y-4">
														{renderExperienceBlock()}
														{renderProjectsBlock()}
													</div>
													<div className={cn("sm:col-span-4 p-4 rounded-lg space-y-4", palette.sidebarBg, palette.sidebarBorder)}>
														{renderSkillsBlock()}
														{renderEducationBlock()}
													</div>
												</div>
											</div>
										)}

										{/* 4. CLASSIC SINGLE COLUMN MINIMALIST (Bronzor / Onyx / Gengar / Rhyhorn / Kakuna) */}
										{(isMinimalist || isHighContrast) && (
											<div className="p-6 sm:p-7 space-y-5">
												{/* Header */}
												<div className={cn("space-y-1.5 pb-3 border-b-2", palette.sidebarBorder || "border-slate-300")}>
													<div className="flex items-start justify-between gap-4">
														<div className="space-y-1">
															<h2 className={cn("text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-950", !fullName && "print:hidden", palette.headerFont)}>
																<InlineEditableText
																	value={fullName}
																	onChange={setFullName}
																	placeholder="Your Full Name"
																	placeholderClassName="before:text-slate-300"
																	singleLine
																/>
															</h2>
															<p className={cn("text-xs font-bold", palette.primaryText, !targetRole && "print:hidden")}>
																<InlineEditableText
																	value={targetRole}
																	onChange={setTargetRole}
																	placeholder="Target Job Title"
																	placeholderClassName="before:text-slate-400 italic font-medium"
																	singleLine
																/>
															</p>
														</div>
														{showPicture && pictureUrl && (
															<img
																src={pictureUrl}
																alt="Profile"
																className={cn(
																	"size-14 object-cover border border-slate-300 shadow-sm shrink-0",
																	pictureShape === "circle" ? "rounded-full" : pictureShape === "rounded" ? "rounded-xl" : "rounded-none"
																)}
															/>
														)}
													</div>
													{renderContactItems()}
													{renderEditableSummary("pt-1 border-t border-slate-100")}
												</div>

												{renderExperienceBlock()}
												{renderProjectsBlock()}
												{renderSkillsBlock()}
												{renderEducationBlock()}
											</div>
										)}
									</div>
								);
							})()}

							{/* Footer under live draft: Draft wording appears as you talk & Read full resume */}
							<div className="space-y-2 pt-1 text-xs print:hidden">
								<div className="flex items-center gap-1.5 text-slate-400 text-[11px]">
									<span className="size-1.5 rounded-full bg-emerald-400" />
									<span>Draft wording appears as you talk. You choose what makes it into your resume.</span>
								</div>

								<button
									type="button"
									onClick={() => setActiveTab("export")}
									className="flex items-center gap-1.5 text-slate-400 hover:text-white transition-colors cursor-pointer text-xs font-semibold"
								>
									<span>👁 Read full resume</span>
								</button>
							</div>

							{/* WHAT ZOE IS EXPLORING Section directly below the live resume preview */}
							{(() => {
								const activeEntry = outlineEntries.find((e) => e.id === (selectedExperienceId || outlineEntries[0]?.id)) || outlineEntries[0];
								const activeIdx = activeEntry ? outlineEntries.findIndex((e) => e.id === activeEntry.id) : 0;
								const totalBullets = outlineEntries.reduce((sum, e) => sum + (e.points?.length || 0), 0);
								const currentQIndex = activeEntry ? (activeExplorationQuestionIndex[activeEntry.id] || 0) : 0;

								return (
									<div className="pt-4 border-t border-slate-800/90 space-y-3.5 print:hidden">
										<div className="flex items-center justify-between">
											<div>
												<h4 className="text-sm font-bold text-white tracking-tight">
													What Zoe is exploring
												</h4>
												<p className="text-[11px] text-slate-400">
													{activeEntry ? `${activeEntry.title} · ${Math.max(1, activeIdx + 1)} of up to 5 bullets` : "Role overview"}
												</p>
											</div>
											<span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300">
												{Math.max(1, activeIdx + 1)}/{Math.max(1, outlineEntries.length)}
											</span>
										</div>

										{/* List of identified experiences with statuses */}
										<div className="rounded-xl border border-slate-800/80 bg-[#09121e] divide-y divide-slate-800/80 overflow-hidden text-xs">
											{/* Role overview item */}
											<div className="p-3 space-y-0.5 bg-slate-900/40">
												<div className="text-xs font-semibold text-slate-200">Role overview</div>
												<div className="text-[11px] text-slate-400">
													{targetRole || "Frontend Developer"}{fullName ? ` · ${fullName}` : ""}
												</div>
											</div>

											{/* Each experience row */}
											{outlineEntries.map((entry) => {
												const isCurrent = activeEntry?.id === entry.id;
												const hasPoints = entry.points && entry.points.length > 0;

												return (
													<div
														key={entry.id}
														onClick={() => {
															setSelectedExperienceId(entry.id);
															setActiveTab("stories");
														}}
														className={cn(
															"p-3 flex items-center justify-between cursor-pointer transition-colors",
															isCurrent ? "bg-emerald-500/10" : "hover:bg-slate-800/40"
														)}
													>
														<div className="space-y-0.5">
															<div className={cn("text-xs font-semibold", isCurrent ? "text-emerald-300 font-bold" : "text-white")}>
																{entry.title}
															</div>
															<div className="text-[11px] text-slate-400">
																{isCurrent ? "Asking now" : hasPoints ? `${entry.points?.length} bullet(s) drafted` : "In progress"}
															</div>
														</div>

														<div className="flex items-center gap-1.5">
															{isCurrent ? (
																<span className="flex items-center gap-1">
																	<span className="size-1.5 rounded-full bg-emerald-400 animate-pulse" />
																	<span className="size-1.5 rounded-full bg-emerald-400 animate-pulse delay-75" />
																	<span className="size-1.5 rounded-full bg-emerald-400 animate-pulse delay-150" />
																</span>
															) : hasPoints ? (
																<CheckCircle className="size-3.5 text-emerald-400" />
															) : (
																<span className="text-slate-600 font-mono">···</span>
															)}
														</div>
													</div>
												);
											})}
										</div>

										{/* Current Topic Breakdown & Checklist matching screenshot */}
										{activeEntry && (
											<div className="rounded-xl border border-slate-800/90 bg-[#060c14] p-3.5 space-y-2.5 text-xs">
												<div className="flex items-center justify-between border-b border-slate-800 pb-2">
													<div>
														<span className="text-xs font-bold text-white block">
															{activeEntry.title}
														</span>
														<span className="text-[10px] text-slate-400">
															Ready to draft · Zoe will ask about the result once
														</span>
													</div>
												</div>

												{/* Checklist items */}
												<div className="space-y-2 pt-1 text-[11px]">
													<div className="flex items-start gap-2 text-slate-200">
														<Check className="size-3.5 text-emerald-400 shrink-0 mt-0.5" />
														<div>
															<span className="font-semibold text-white">The work & challenge</span>
															<span className="text-[10px] text-emerald-400/90 font-mono ml-2">REQUIRED</span>
															<p className="text-slate-400 text-[10px] mt-0.5">
																{activeEntry.description || "Identified from your story"}
															</p>
														</div>
													</div>

													<div className="flex items-start gap-2 text-slate-200">
														<Check className="size-3.5 text-emerald-400 shrink-0 mt-0.5" />
														<div>
															<span className="font-semibold text-white">Your contribution</span>
															<span className="text-[10px] text-emerald-400/90 font-mono ml-2">REQUIRED</span>
															<p className="text-slate-400 text-[10px] mt-0.5">
																{activeEntry.points && activeEntry.points.length > 0
																	? activeEntry.points[0]
																	: "Specific modules, preview rendering, and UI engineered"}
															</p>
														</div>
													</div>

													<div className={cn(
														"p-2 rounded-lg border flex items-start gap-2",
														currentQIndex >= 1
															? "border-emerald-500/30 bg-emerald-950/20 text-slate-200"
															: "border-emerald-500/40 bg-emerald-950/30 text-white"
													)}>
														<span className="size-2 rounded-full bg-emerald-400 mt-1 shrink-0" />
														<div>
															<div className="flex items-center gap-2">
																<span className="font-bold text-white">Results & evidence</span>
																<span className="text-[9px] font-mono text-emerald-300 px-1.5 py-0.2 rounded bg-emerald-500/20 border border-emerald-500/30">
																	{currentQIndex >= 1 ? "CAPTURED" : "ZOE IS ASKING NOW"}
																</span>
															</div>
															<p className="text-slate-300 text-[10px] mt-0.5">
																{currentQIndex >= 1 && activeEntry.points && activeEntry.points.length > 1
																	? activeEntry.points[1]
																	: "Impact, latency, user feedback, or measured outcomes"}
															</p>
														</div>
													</div>

													<div className="flex items-start gap-2 text-slate-400">
														<Check className="size-3 text-slate-500 shrink-0 mt-0.5" />
														<div>
															<span className="font-semibold text-slate-300">Scale & complexity</span>
															<span className="text-[9px] text-slate-500 font-mono ml-2">OPTIONAL</span>
															<p className="text-slate-500 text-[10px] mt-0.5">
																{activeEntry.organization ? `${activeEntry.organization} · ` : ""}Frontend preview rendering
															</p>
														</div>
													</div>
												</div>
											</div>
										)}
									</div>
								);
							})()}
						</div>
					</aside>
				)}

				{/* FINAL SUMMARY & CONFIRMATION MODAL (Sections 10, 11, 12) */}
				{showFinalSummaryModal && (
					<div
						className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 sm:p-6 animate-in fade-in duration-200"
						onClick={() => setShowFinalSummaryModal(false)}
					>
						<div
							className="relative w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl border border-emerald-500/40 bg-[#08121f] text-slate-100 shadow-2xl overflow-hidden"
							onClick={(e) => e.stopPropagation()}
						>
							{/* Header */}
							<div className="flex items-start justify-between border-b border-slate-800 px-6 py-5 bg-[#091526]">
								<div className="space-y-1">
									<div className="flex items-center gap-2">
										<span className="text-xs font-bold text-emerald-400 uppercase tracking-wider">
											FINAL EXPERIENCE SUMMARY & CONFIRMATION
										</span>
										<span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
											{outlineEntries.length} Experiences
										</span>
									</div>
									<h2 className="text-xl font-bold text-white leading-snug">
										"Here's what we can add from your experience{outlineEntries[0]?.organization ? ` at ${outlineEntries[0].organization}` : ""}."
									</h2>
									<p className="text-xs text-slate-300">
										Review your collected points across all experiences. Edit points, remove incorrect items, or add missing details before finalizing.
									</p>
								</div>

								<button
									type="button"
									onClick={() => setShowFinalSummaryModal(false)}
									className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
								>
									✕
								</button>
							</div>

							{/* Scrollable Experiences Review List */}
							<div className="flex-1 overflow-y-auto p-6 space-y-5">
								{outlineEntries.map((entry, eIdx) => {
									const bulletList = entry.points && entry.points.length > 0
										? entry.points
										: [entry.description || `Built responsive solutions and key features as ${entry.title}.`];

									return (
										<div
											key={entry.id}
											className="rounded-2xl border border-slate-800 bg-[#09111e] p-5 space-y-3.5 shadow-md"
										>
											{/* Experience Header */}
											<div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
												<div className="flex items-center gap-2">
													<span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 uppercase border border-emerald-500/30">
														#{eIdx + 1} · {entry.category}
													</span>
													<h3 className="text-sm font-bold text-white">
														{entry.title}
													</h3>
													{entry.organization && (
														<span className="text-xs text-slate-400 font-medium">
															at {entry.organization}
														</span>
													)}
												</div>

												<button
													type="button"
													onClick={() => {
														setAddingPointEntryId(addingPointEntryId === entry.id ? null : entry.id);
														setNewPointInputText("");
													}}
													className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-[11px] font-semibold text-slate-200 transition-colors cursor-pointer"
												>
													<Plus className="size-3 text-emerald-400" />
													<span>Add bullet point</span>
												</button>
											</div>

											{/* Inline New Point Input Form */}
											{addingPointEntryId === entry.id && (
												<div className="rounded-xl border border-emerald-500/40 bg-[#0b1728] p-3 space-y-2 animate-in fade-in duration-150">
													<label className="text-[11px] font-semibold text-emerald-400">Add missing detail or point:</label>
													<input
														type="text"
														value={newPointInputText}
														onChange={(e) => setNewPointInputText(e.target.value)}
														placeholder="e.g. Optimized real-time data sync reducing load times by 30%..."
														className="w-full rounded-lg bg-[#07101c] border border-slate-700 px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none focus:border-emerald-500"
														autoFocus
													/>
													<div className="flex items-center justify-end gap-2">
														<button
															type="button"
															onClick={() => setAddingPointEntryId(null)}
															className="text-xs text-slate-400 hover:text-white px-2 py-1"
														>
															Cancel
														</button>
														<button
															type="button"
															onClick={() => handleAddPointToEntry(entry.id, newPointInputText)}
															className="px-3 py-1 rounded-lg bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs"
														>
															Add point
														</button>
													</div>
												</div>
											)}

											{/* Bullet Points List */}
											<div className="space-y-2">
												{bulletList.map((bullet, bIdx) => {
													const pointKey = `${entry.id}_${bIdx}`;
													const isEditing = editingPointKey === pointKey;

													return (
														<div
															key={pointKey}
															className="rounded-xl border border-slate-800/90 bg-[#070e18] p-3 flex items-start justify-between gap-3 group hover:border-slate-700 transition-colors"
														>
															{isEditing ? (
																<div className="flex-1 space-y-2">
																	<textarea
																		rows={2}
																		value={editingPointText}
																		onChange={(e) => setEditingPointText(e.target.value)}
																		className="w-full rounded-lg bg-[#0b1424] border border-emerald-500/60 p-2 text-xs text-white outline-none resize-none"
																		autoFocus
																	/>
																	<div className="flex items-center justify-end gap-2">
																		<button
																			type="button"
																			onClick={() => setEditingPointKey(null)}
																			className="text-xs text-slate-400 hover:text-white px-2 py-1"
																		>
																			Cancel
																		</button>
																		<button
																			type="button"
																			onClick={() => handleEditPoint(entry.id, bIdx, editingPointText)}
																			className="px-3 py-1 rounded-lg bg-emerald-500 text-slate-950 font-bold text-xs"
																		>
																			Save
																		</button>
																	</div>
																</div>
															) : (
																<>
																	<div className="flex items-start gap-2 flex-1">
																		<span className="text-emerald-400 font-bold text-sm leading-none mt-0.5">•</span>
																		<p className="text-xs text-slate-200 leading-relaxed">
																			{bullet}
																		</p>
																	</div>
																	<div className="flex items-center gap-1 opacity-80 group-hover:opacity-100 transition-opacity shrink-0">
																		<button
																			type="button"
																			onClick={() => {
																				setEditingPointKey(pointKey);
																				setEditingPointText(bullet);
																			}}
																			className="p-1 rounded text-slate-400 hover:text-emerald-300 hover:bg-slate-800 transition-colors"
																			title="Edit point"
																		>
																			<Edit3 className="size-3.5" />
																		</button>
																		<button
																			type="button"
																			onClick={() => handleRemovePoint(entry.id, bIdx)}
																			className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
																			title="Remove point"
																		>
																			<Trash2 className="size-3.5" />
																		</button>
																	</div>
																</>
															)}
														</div>
													);
												})}
											</div>
										</div>
									);
								})}
							</div>

							{/* Footer Actions: Ask for Final Confirmation */}
							<div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-slate-800 px-6 py-4 bg-[#091526]">
								<span className="text-xs text-slate-300">
									Does anything else need to be changed or added?
								</span>

								<div className="flex items-center gap-2.5 w-full sm:w-auto">
									<button
										type="button"
										onClick={() => setShowFinalSummaryModal(false)}
										className="flex-1 sm:flex-initial px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300 transition-colors cursor-pointer"
									>
										Continue editing
									</button>
									<button
										type="button"
										onClick={handleConfirmAndGenerateFinal}
										className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs sm:text-sm shadow-lg shadow-emerald-500/20 active:scale-95 transition-all cursor-pointer"
									>
										<Check className="size-4" />
										<span>Confirm & Save Experiences</span>
									</button>
								</div>
							</div>
						</div>
					</div>
				)}

				{/* HOW ZOE HELPS EXPLANATION MODAL (Requirement 19) */}
				{showHowZoeHelpsModal && (
					<div
						className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 sm:p-6 animate-in fade-in duration-200"
						onClick={() => setShowHowZoeHelpsModal(false)}
					>
						<div
							className="relative w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-emerald-500/40 bg-[#08121f] text-slate-100 shadow-2xl overflow-hidden"
							onClick={(e) => e.stopPropagation()}
						>
							{/* Header */}
							<div className="flex items-start justify-between border-b border-slate-800 px-6 py-5 bg-[#091526]">
								<div className="space-y-1">
									<div className="flex items-center gap-2">
										<Sparkles className="size-4 text-emerald-400" />
										<span className="text-xs font-bold text-emerald-400 uppercase tracking-wider">
											TRANSPARENCY & METHODOLOGY
										</span>
									</div>
									<h2 className="text-xl font-bold text-white leading-snug">
										How Zoe Helps You Craft Your Resume
									</h2>
									<p className="text-xs text-slate-300">
										Understanding how Zoe analyzes your story, extracts verified experiences, and constructs achievement statements.
									</p>
								</div>

								<button
									type="button"
									onClick={() => setShowHowZoeHelpsModal(false)}
									className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
								>
									<X className="size-5" />
								</button>
							</div>

							{/* Content Body */}
							<div className="overflow-y-auto p-6 space-y-5 text-xs text-slate-300 leading-relaxed">
								{/* Section 1 */}
								<div className="p-4 rounded-xl border border-slate-800 bg-[#060c14] space-y-2">
									<h3 className="text-sm font-bold text-white flex items-center gap-2">
										<span className="size-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-xs font-mono">1</span>
										<span>Multi-Experience Identification</span>
									</h3>
									<p className="text-slate-300">
										When you describe your work, Zoe parses your sentence structure, technologies, and achievements. Instead of blending everything into one generic summary, Zoe separates each project, feature, and mentoring contribution into standalone outline items.
									</p>
									<div className="p-2.5 rounded-lg bg-slate-900/80 border border-slate-800 text-[11px] font-mono text-emerald-300">
										Prompt rule: Never invent technologies, statistics, or responsibilities not mentioned by the candidate.
									</div>
								</div>

								{/* Section 2 */}
								<div className="p-4 rounded-xl border border-slate-800 bg-[#060c14] space-y-2">
									<h3 className="text-sm font-bold text-white flex items-center gap-2">
										<span className="size-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-xs font-mono">2</span>
										<span>Single-Focus Contextual Exploration</span>
									</h3>
									<p className="text-slate-300">
										Instead of bombarding you with 4–5 repetitive questions per item, Zoe synthesizes what you already said and poses <strong>one specific question</strong> targeting only missing information (such as personal architecture contribution or user outcomes).
									</p>
									<div className="space-y-1 pt-1 text-[11px]">
										<div className="text-slate-400 font-semibold">Achievement Interview Template:</div>
										<div className="p-2 rounded bg-slate-950 border border-slate-800 text-slate-300 italic">
											"For [Experience Title], what parts did you personally build or lead, and what was the outcome once shipped?"
										</div>
									</div>
								</div>

								{/* Section 3 */}
								<div className="p-4 rounded-xl border border-slate-800 bg-[#060c14] space-y-2">
									<h3 className="text-sm font-bold text-white flex items-center gap-2">
										<span className="size-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-xs font-mono">3</span>
										<span>Smart Priority Ordering</span>
									</h3>
									<p className="text-slate-300">
										Zoe automatically calculates a strength and relevance score based on your target role (<strong className="text-white">{targetRole}</strong>). Leadership, mentoring, and technical architecture are prioritized at the top to give hiring managers maximum signal.
									</p>
								</div>

								{/* Section 4 */}
								<div className="p-4 rounded-xl border border-slate-800 bg-[#060c14] space-y-2">
									<h3 className="text-sm font-bold text-white flex items-center gap-2">
										<span className="size-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-xs font-mono">4</span>
										<span>Live Summary & Workspace Outline</span>
									</h3>
									<p className="text-slate-300">
										Your professional summary updates automatically as new experiences are verified. You maintain 100% control to review, edit, or remove any wording at any time.
									</p>
								</div>
							</div>

							{/* Footer */}
							<div className="flex items-center justify-end border-t border-slate-800 px-6 py-4 bg-[#091526]">
								<button
									type="button"
									onClick={() => setShowHowZoeHelpsModal(false)}
									className="px-5 py-2 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs cursor-pointer"
								>
									Got it
								</button>
							</div>
						</div>
					</div>
				)}

				{/* Template Gallery Modal */}
				{showTemplateModal && (
					<div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
						<div className="relative w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-800 bg-[#08121f] text-slate-100 shadow-2xl overflow-hidden">
							{/* Modal Header */}
							<div className="flex items-center justify-between border-b border-slate-800 px-6 py-5 bg-[#091526]">
								<div className="flex items-center gap-3">
									<div className="size-9 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
										<Palette className="size-4" />
									</div>
									<div>
										<h2 className="text-lg font-bold text-white flex items-center gap-2">
											<span>Choose a Template</span>
											<span className="text-xs font-mono font-normal px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
												Current: {selectedTemplate}
											</span>
										</h2>
										<p className="text-xs text-slate-400">
											Select a visual layout for your resume. Changes reflect live on your resume sheet.
										</p>
									</div>
								</div>

								<button
									type="button"
									onClick={() => setShowTemplateModal(false)}
									className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
								>
									<X className="size-5" />
								</button>
							</div>

							{/* Template Grid Body */}
							<div className="overflow-y-auto p-6">
								<div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
									{[
										{ id: "Azurill", name: "Azurill", desc: "Two-column with bold sidebar", color: "bg-blue-500", img: "/templates/jpg/azurill.jpg" },
										{ id: "Bronzor", name: "Bronzor", desc: "Corporate & conservative header", color: "bg-slate-700", img: "/templates/jpg/bronzor.jpg" },
										{ id: "Chikorita", name: "Chikorita", desc: "Modern fresh two-column", color: "bg-emerald-600", img: "/templates/jpg/chikorita.jpg" },
										{ id: "Gengar", name: "Gengar", desc: "High-contrast technical layout", color: "bg-purple-600", img: "/templates/jpg/gengar.jpg" },
										{ id: "Lapras", name: "Lapras", desc: "Deep blue professional header", color: "bg-indigo-700", img: "/templates/jpg/lapras.jpg" },
										{ id: "Onyx", name: "Onyx", desc: "Sharp minimalist structure", color: "bg-rose-600", img: "/templates/jpg/onyx.jpg" },
										{ id: "Pikachu", name: "Pikachu", desc: "Dynamic accented layout", color: "bg-amber-500", img: "/templates/jpg/pikachu.jpg" },
										{ id: "Leafish", name: "Leafish", desc: "Clean nature-inspired green", color: "bg-lime-600", img: "/templates/jpg/leafish.jpg" },
										{ id: "Ditgar", name: "Ditgar", desc: "Grid-based modular layout", color: "bg-sky-600", img: "/templates/jpg/ditgar.jpg" },
										{ id: "Ditto", name: "Ditto", desc: "Compact single-page design", color: "bg-pink-600", img: "/templates/jpg/ditto.jpg" },
										{ id: "Glalie", name: "Glalie", desc: "Clean executive layout", color: "bg-slate-600", img: "/templates/jpg/glalie.jpg" },
										{ id: "Kakuna", name: "Kakuna", desc: "Warm contrast traditional", color: "bg-yellow-600", img: "/templates/jpg/kakuna.jpg" },
										{ id: "Rhyhorn", name: "Rhyhorn", desc: "Robust structured engineer layout", color: "bg-cyan-600", img: "/templates/jpg/rhyhorn.jpg" },
									].map((tmpl) => {
										const isSelected = selectedTemplate.toLowerCase() === tmpl.id.toLowerCase();
										return (
											<div
												key={tmpl.id}
												onClick={() => {
													handleSelectTemplate(tmpl.id);
													toast.success(`Template switched to ${tmpl.name}!`);
												}}
												className={cn(
													"group relative rounded-xl border p-3 flex flex-col justify-between cursor-pointer transition-all bg-[#091524]",
													isSelected
														? "border-emerald-500 ring-2 ring-emerald-500/40 bg-[#091c28]"
														: "border-slate-800 hover:border-slate-700 hover:bg-[#0c1a2d]"
												)}
											>
												{/* Template Thumbnail Preview */}
												<div className="relative aspect-[3/4] w-full rounded-lg bg-slate-900 overflow-hidden mb-2.5 border border-slate-800/80">
													<img
														src={tmpl.img}
														alt={tmpl.name}
														className="w-full h-full object-cover object-top transition-transform group-hover:scale-105"
														onError={(e) => {
															// Fallback placeholder if image not rendered
															(e.target as HTMLElement).style.display = "none";
														}}
													/>
													<div className={cn("absolute top-2 left-2 size-3 rounded-full shadow-sm", tmpl.color)} />
													{isSelected && (
														<div className="absolute top-2 right-2 size-5 rounded-full bg-emerald-500 text-slate-950 flex items-center justify-center shadow-md">
															<Check className="size-3 stroke-[3]" />
														</div>
													)}
												</div>

												{/* Info */}
												<div className="space-y-0.5">
													<div className="flex items-center justify-between">
														<span className="text-xs font-bold text-white group-hover:text-emerald-300 transition-colors">
															{tmpl.name}
														</span>
														{isSelected && (
															<span className="text-[10px] font-mono text-emerald-400 font-bold uppercase">
																Active
															</span>
														)}
													</div>
													<p className="text-[11px] text-slate-400 line-clamp-1">
														{tmpl.desc}
													</p>
												</div>
											</div>
										);
									})}
								</div>
							</div>

							{/* Footer */}
							<div className="flex items-center justify-between border-t border-slate-800 px-6 py-4 bg-[#091526]">
								<span className="text-xs text-slate-400">
									Selected: <strong className="text-white">{selectedTemplate}</strong>
								</span>
								<button
									type="button"
									onClick={() => setShowTemplateModal(false)}
									className="px-5 py-2 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs cursor-pointer shadow-md"
								>
									Done
								</button>
							</div>
						</div>
					</div>
				)}

				{/* Quick Add Project / Activity / Education Modal */}
				{quickAddSectionModalOpen && (
					<div
						className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in duration-200"
						onClick={() => setQuickAddSectionModalOpen(false)}
					>
						<div
							className="relative w-full max-w-lg rounded-2xl border border-slate-800 bg-[#09121f] text-slate-100 shadow-2xl p-6 sm:p-7 space-y-5"
							onClick={(e) => e.stopPropagation()}
						>
							<div className="flex items-center justify-between pb-2 border-b border-slate-800">
								<div>
									<span className="text-[10px] font-mono tracking-wider uppercase text-emerald-400 font-bold block">
										ADD TO YOUR RESUME
									</span>
									<h3 className="text-lg font-bold text-white">
										{quickAddCategory === "work" && "Add work experience / internship"}
										{quickAddCategory === "projects" && "Add a project"}
										{quickAddCategory === "education" && "Add education / degree"}
										{quickAddCategory === "volunteer" && "Add volunteering & activity"}
									</h3>
								</div>
								<button
									type="button"
									onClick={() => setQuickAddSectionModalOpen(false)}
									className="text-slate-400 hover:text-white p-1 cursor-pointer transition-colors"
									title="Close"
								>
									✕
								</button>
							</div>

							<div className="space-y-4 text-xs">
								<div className="space-y-1.5">
									<label className="font-semibold text-slate-300">
										{quickAddCategory === "work" && "Job title"}
										{quickAddCategory === "projects" && "Project title"}
										{quickAddCategory === "education" && "Degree / Qualification"}
										{quickAddCategory === "volunteer" && "Role / Activity"}
										<span className="text-emerald-400 font-bold ml-1">*</span>
									</label>
									<input
										type="text"
										value={quickAddTitle}
										onChange={(e) => {
											setQuickAddTitle(sanitizeToCharactersOnly(e.target.value, true));
										}}
										placeholder={
											quickAddCategory === "work"
												? "e.g. Frontend Developer, Software Engineer Intern"
												: quickAddCategory === "projects"
													? "e.g. AI Resume Builder, E-commerce App"
													: quickAddCategory === "education"
														? "e.g. B.Tech Computer Science, Web Development Certificate"
														: "e.g. Open Source Contributor, Mentor"
										}
										autoFocus
										className={`w-full rounded-xl bg-[#0b1424] border ${quickAddTitle && (getCharacterOnlyValidationError(quickAddTitle, "Title", 2, true) || getTextValidationError(quickAddTitle, "Title", 2, true)) ? "border-rose-500" : "border-slate-700 focus:border-emerald-500"} px-3.5 py-2.5 text-xs text-white placeholder-slate-500 outline-none transition-colors`}
									/>
									{quickAddTitle && (getCharacterOnlyValidationError(quickAddTitle, "Title", 2, true) || getTextValidationError(quickAddTitle, "Title", 2, true)) && (
										<p className="text-[11px] text-rose-400 mt-1">{getCharacterOnlyValidationError(quickAddTitle, "Title", 2, true) || getTextValidationError(quickAddTitle, "Title", 2, true)}</p>
									)}
								</div>

								<div className="grid grid-cols-2 gap-3">
									<div className="space-y-1.5">
										<label className="font-semibold text-slate-300">
											{quickAddCategory === "work" && "Company / Organization"}
											{quickAddCategory === "projects" && "Tech stack / tools"}
											{quickAddCategory === "education" && "School / University"}
											{quickAddCategory === "volunteer" && "Organization / Community"}
										</label>
										<input
											type="text"
											value={quickAddOrg}
											onChange={(e) => {
												setQuickAddOrg(sanitizeToCharactersOnly(e.target.value, true));
											}}
											placeholder={
												quickAddCategory === "work"
													? "e.g. Google, Acme Corp, Startup"
													: quickAddCategory === "projects"
														? "e.g. React, Next.js, Node.js"
														: quickAddCategory === "education"
															? "e.g. Stanford University, NavGurukul"
															: "e.g. Local Community Center, Open Source"
											}
											className="w-full rounded-xl bg-[#0b1424] border border-slate-700 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 outline-none"
										/>
									</div>

									<div className="space-y-1.5">
										<label className="font-semibold text-slate-300">Dates (Optional)</label>
										<input
											type="text"
											value={quickAddDates}
											onChange={(e) => setQuickAddDates(e.target.value)}
											placeholder="e.g. 2023 – 2024"
											className={`w-full rounded-xl bg-[#0b1424] border ${quickAddDates && getDatePeriodValidationError(quickAddDates, false) ? "border-rose-500" : "border-slate-700 focus:border-emerald-500"} px-3 py-2 text-xs text-white placeholder-slate-500 outline-none transition-colors`}
										/>
										{quickAddDates && getDatePeriodValidationError(quickAddDates, false) && (
											<p className="text-[11px] text-rose-400 mt-1">{getDatePeriodValidationError(quickAddDates, false)}</p>
										)}
									</div>
								</div>

								<div className="space-y-1.5">
									<label className="font-semibold text-slate-300">Quick description / key note (Optional)</label>
									<textarea
										rows={2}
										value={quickAddDescription}
										onChange={(e) => setQuickAddDescription(e.target.value)}
										placeholder="Brief summary of what you did or built..."
										className="w-full rounded-xl border border-slate-700 bg-[#0b1424] p-3 text-xs text-white placeholder-slate-500 focus:border-emerald-500 outline-none resize-none"
									/>
								</div>
							</div>

							<div className="flex items-center justify-between pt-2 border-t border-slate-800">
								<button
									type="button"
									onClick={() => setQuickAddSectionModalOpen(false)}
									className="text-xs text-slate-400 hover:text-white cursor-pointer transition-colors"
								>
									Cancel
								</button>

								<div className="flex items-center gap-2">
									<button
										type="button"
										onClick={() => handleSaveQuickAddSection(false)}
										className="px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 cursor-pointer"
									>
										Add to outline
									</button>
									<button
										type="button"
										onClick={() => handleSaveQuickAddSection(true)}
										className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#ccf873] hover:bg-[#bdf35a] text-slate-950 font-bold text-xs cursor-pointer shadow-md"
									>
										<Mic className="size-3.5" />
										<span>Start story with Zoe →</span>
									</button>
								</div>
							</div>
						</div>
					</div>
				)}

				{finalReviewResult && (
					<ReviewDrawer
						result={finalReviewResult}
						open={showFinalReviewDrawer}
						onOpenChange={setShowFinalReviewDrawer}
						onNavigateSection={(sectionId) => {
							if (sectionId === "basics") {
								setActiveTab("details");
								setDetailsSubTab("contact");
							} else if (sectionId === "skills") {
								setActiveTab("details");
								setDetailsSubTab("skills");
							} else if (sectionId === "summary") {
								setActiveTab("details");
								setDetailsSubTab("summary");
							} else {
								setActiveTab("stories");
								setStoriesViewMode("overview");
							}
						}}
					/>
				)}
			</div>
		</div>
	);
}