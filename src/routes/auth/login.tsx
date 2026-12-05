import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useEffect } from "react";
import { useAuth } from "@/hooks/useAuth";
import { redirectToZuvyLogin } from "@/utils/zuvy-redirect";

export const Route = createFileRoute("/auth/login")({
	component: LoginPage,
});

export function LoginPage() {
	const navigate = useNavigate();
	const { isAuthenticated } = useAuth();

	// If already authenticated, redirect to the dashboard
	useEffect(() => {
		if (isAuthenticated) {
			navigate({ to: "/dashboard/resumes" as any });
		}
	}, [isAuthenticated, navigate]);

	return (
		<div
			className="min-h-screen text-white flex flex-col justify-center px-4 py-12 sm:px-6 lg:px-8 selection:bg-emerald-500/30 selection:text-white"
			style={{
				background: "linear-gradient(145deg, #050b14 0%, #0f172a 100%)",
				fontFamily: "'Plus Jakarta Sans', sans-serif",
			}}
		>
			<div className="w-full max-w-md mx-auto">
				<button
					type="button"
					onClick={() => navigate({ to: "/" as any })}
					className="group inline-flex items-center gap-2 text-sm font-medium text-slate-400 hover:text-emerald-400 transition-colors mb-8 cursor-pointer"
				>
					<ArrowLeft className="size-4 group-hover:-translate-x-1 transition-transform" />
					<span>Back</span>
				</button>

				<div className="mb-6">
					<span className="text-xs font-bold uppercase tracking-widest text-emerald-400 block mb-2">
						ZUVY ACCOUNT
					</span>
					<h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white leading-tight mb-3">
						Sign in with Zuvy
					</h1>
					<p className="text-slate-400 text-sm sm:text-base leading-relaxed">
						Authenticate with your Zuvy account to continue building and syncing your resumes.
					</p>
				</div>

				<div className="rounded-2xl border border-slate-800/80 bg-[#0b1322]/90 p-6 sm:p-7 shadow-2xl backdrop-blur-md space-y-4">
					<button
						type="button"
						onClick={() => redirectToZuvyLogin("/dashboard/resumes")}
						className="w-full inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm shadow-md shadow-emerald-500/20 transition-all cursor-pointer active:scale-95"
					>
						<span>Continue to Zuvy Login</span>
						<ArrowRight className="size-4" />
					</button>

					<p className="text-xs text-slate-400 pt-2 leading-relaxed border-t border-slate-800/80">
						You will be redirected to Zuvy to sign in and returned automatically with your session token.
					</p>
				</div>
			</div>
		</div>
	);
}
