"use client";
import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import axios from "axios";
import { SocialIcon } from "react-social-icons";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  LoaderCircle,
  Send,
} from "lucide-react";
import { FormErrors, Status } from "../../../types/contact.type";
import {
  GitHubLink,
  InstagramLink,
  LinkedInLink,
  YouTubeLink,
} from "../../../utils/main.util";
import PageWrapper from "../PageWrapper";
import ShimmerButton from "../Utils/ShimmerButton";
import ShimmerLinkNormal from "../Utils/ShimmerLinkNormal";

type Step = 1 | 2 | 3;

const fadeUp = (delay = 0) => ({
  initial: { opacity: 0, y: 20 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.6, delay },
});

const fadeIn = (delay = 0) => ({
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  transition: { duration: 0.6, delay },
});

const stepCopy: Record<Step, { title: string; subtitle: string }> = {
  1: {
    title: "What are you working on?",
    subtitle: "Please make sure to explain whatever you want my help in.",
  },
  2: {
    title: "What should I call you?",
    subtitle: "Just your name — so I know who I'm talking to.",
  },
  3: {
    title: "Can you please tell your email?",
    subtitle: "So I can contact you back.",
  },
};

const ALLOWED_EMAIL_DOMAINS = [
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
];

const NAME_REGEX = /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ' .-]*$/;
const EMAIL_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

const formatPascalCaseName = (value: string) =>
  value
    .split(" ")
    .map((word) =>
      word
        ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
        : word
    )
    .join(" ");

const inputClass = (hasError: boolean) => `
  w-full bg-transparent border
  ${hasError ? "border-red-600" : "border-stone-800"}
  focus:border-stone-500
  text-stone-300 text-[12px] tracking-widest
  p-3 outline-none
  transition-colors duration-200
  placeholder:text-stone-700
  disabled:opacity-40
`;

async function fireConfetti() {
  try {
    const confetti = (await import("canvas-confetti")).default;
    const colors = ["#ffffff", "#d6d3d1", "#a8a29e", "#78716c"];
    confetti({
      particleCount: 90,
      spread: 75,
      origin: { y: 0.6 },
      colors,
      disableForReducedMotion: true,
    });
  } catch {
    // Confetti is purely decorative; ignore failures.
  }
}

export default function ContactPage() {
  const [step, setStep] = useState<Step>(1);
  const [direction, setDirection] = useState(1);
  const [message, setMessage] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [errors, setErrors] = useState<FormErrors>({});

  const validateStep = (currentStep: Step): FormErrors => {
    const newErrors: FormErrors = {};

    if (currentStep === 1) {
      const trimmedMessage = message.trim();
      if (!trimmedMessage) newErrors.message = "message is required";
      else if (trimmedMessage.length < 10)
        newErrors.message = "message must be at least 10 characters";
      else if (trimmedMessage.length > 1000)
        newErrors.message = "message must be less than 1000 characters";
      else if (!/[A-Za-z0-9]/.test(trimmedMessage))
        newErrors.message = "message must contain some details";
    }

    if (currentStep === 2) {
      const trimmedName = name.trim();
      if (!trimmedName) newErrors.name = "name is required";
      else if (trimmedName.length < 2)
        newErrors.name = "name must be at least 2 characters";
      else if (trimmedName.length > 50)
        newErrors.name = "name must be less than 50 characters";
      else if (/\s{2,}/.test(trimmedName))
        newErrors.name = "name cannot contain multiple spaces in a row";
      else if (!NAME_REGEX.test(trimmedName))
        newErrors.name =
          "name can only contain letters, spaces, hyphens, apostrophes, and periods";
    }

    if (currentStep === 3) {
      const trimmedEmail = email.trim().toLowerCase();
      if (!trimmedEmail) newErrors.email = "email is required";
      else if (trimmedEmail.length > 254)
        newErrors.email = "email address is too long";
      else if (!EMAIL_REGEX.test(trimmedEmail))
        newErrors.email = "please enter a valid email address";
      else {
        const [localPart, domain] = trimmedEmail.split("@");
        if (localPart.length > 64)
          newErrors.email = "email username is too long";
        else if (
          localPart.startsWith(".") ||
          localPart.endsWith(".") ||
          localPart.includes("..")
        )
          newErrors.email = "email contains invalid periods";
        else if (!ALLOWED_EMAIL_DOMAINS.includes(domain))
          newErrors.email =
            "please use a Gmail or Outlook email address";
      }
    }

    return newErrors;
  };

  const goNext = () => {
    const validationErrors = validateStep(step);
    setErrors(validationErrors);
    if (Object.keys(validationErrors).length > 0) return;
    setErrorMsg("");
    setDirection(1);
    setStep((current) => (current < 3 ? ((current + 1) as Step) : current));
  };

  const goBack = () => {
    if (status === "loading") return;
    setErrors({});
    setErrorMsg("");
    setDirection(-1);
    setStep((current) => (current > 1 ? ((current - 1) as Step) : current));
  };

  const resetForm = () => {
    setStep(1);
    setDirection(1);
    setMessage("");
    setName("");
    setEmail("");
    setErrors({});
    setStatus("idle");
    setErrorMsg("");
  };

  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (status === "loading") return;

    if (step < 3) {
      goNext();
      return;
    }

    const validationErrors = validateStep(3);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      return;
    }

    setStatus("loading");
    setErrorMsg("");
    setErrors({});

    try {
      const { data } = await axios.post(
        "https://api.web3forms.com/submit",
        {
          access_key: process.env.NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY,
          name: formatPascalCaseName(name.trim()),
          email: email.trim().toLowerCase(),
          message: message.trim(),
        },
        {
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
        }
      );

      if (data.success) {
        setStatus("success");
        void fireConfetti();
      } else {
        setStatus("error");
        setErrorMsg(data.message ?? "Something went wrong.");
      }
    } catch (err: unknown) {
      setStatus("error");
      if (axios.isAxiosError(err)) {
        setErrorMsg(
          err.response?.data?.message ?? "Network error. Please try again."
        );
      } else {
        setErrorMsg("Network error. Please try again.");
      }
    }
  };

  const socials = [
    { url: GitHubLink, label: "github" },
    { url: LinkedInLink, label: "linkedin" },
    { url: YouTubeLink, label: "youtube" },
    { url: InstagramLink, label: "instagram" },
  ];

  const firstName = name.trim().split(/\s+/)[0];
  const heading =
    status === "success"
      ? {
          title: "Message sent",
          subtitle: "I'll get back to you shortly.",
        }
      : stepCopy[step];

  return (
    <PageWrapper>
      <div className="text-white min-h-screen px-6 py-24 max-w-5xl mx-auto">
        {/* ── Header ── */}
        <motion.div
          {...fadeIn(0)}
          className="border-l border-stone-950 pl-6 mb-20"
        >
          <p className="text-[10px] tracking-[0.5em] text-stone-700 uppercase mb-3">
            Get in touch
          </p>
          <h1 className="text-5xl md:text-7xl font-cinzel tracking-wide uppercase leading-none">
            Contact
          </h1>
          <p className="text-[10px] tracking-[0.4em] text-stone-700 uppercase mt-3">
            Let&apos;s build something together
          </p>
        </motion.div>

        {/* ── Timeline ── */}
        <div className="relative">
          {/* Vertical line */}
          <div className="absolute left-0 top-0 bottom-0 w-px bg-stone-700" />

          <div className="flex flex-col">
            {/* ── Section 1: Socials ── */}
            <motion.div {...fadeUp(0.1)} className="relative pl-10 pb-16">
              <div className="absolute left-0 top-1.5 -translate-x-1/2 w-2 h-2 border border-stone-700 bg-stone-900" />

              <div className="flex items-center gap-3 mb-3">
                <span className="text-[9px] tracking-[0.35em] uppercase text-stone-400">
                  Social
                </span>
                <span className="text-[9px] text-stone-400">&mdash;</span>
                <span className="text-[9px] tracking-[0.3em] uppercase text-stone-400">
                  Links
                </span>
              </div>

              <h2 className="font-cinzel text-xl tracking-wide uppercase text-white mb-1">
                Find me on
              </h2>
              <p className="text-[12px] tracking-[0.3em] uppercase text-stone-600 mb-6">
                the web
              </p>

              {/* Social cards grid */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-5">
                {socials.map(({ url, label }) => (
                  <ShimmerLinkNormal key={label} href={url} external>
                    <SocialIcon
                      url={url}
                      as="div"
                      style={{ height: 32, pointerEvents: "none" }}
                      bgColor="transparent"
                      className="opacity-50 group-hover:opacity-100 transition-all duration-300 group-hover:scale-110"
                    />
                    <span className="uppercase">{label}</span>
                  </ShimmerLinkNormal>
                ))}
              </div>
            </motion.div>

            {/* ── Section 2: Form ── */}
            <motion.div {...fadeUp(0.2)} className="relative pl-10 pb-0">
              {/* Dot */}
              <div className="absolute left-0 top-2.5 -translate-x-1/2 w-2 h-2 border border-stone-700 bg-stone-900" />

              <div className="mb-6 min-h-[68px]">
                <AnimatePresence mode="wait">
                  <motion.div
                    key={status === "success" ? "success" : step}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.2, ease: "easeOut" }}
                  >
                    <h2 className="font-cinzel text-xl tracking-wide uppercase text-white mb-1">
                      {heading.title}
                    </h2>
                    <p className="text-[12px] tracking-[0.3em] uppercase text-stone-400">
                      {heading.subtitle}
                    </p>
                  </motion.div>
                </AnimatePresence>
              </div>

              {status === "success" ? (
                <motion.div
                  initial={{ opacity: 0, y: 16, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
                  className="relative max-w-lg overflow-hidden border border-stone-800 bg-stone-950/40 p-8"
                >
                  <div className="absolute -top-24 -right-24 w-56 h-56 rounded-full bg-white/5 blur-3xl pointer-events-none" />

                  <div className="relative flex items-center justify-center w-16 h-16 rounded-full border border-stone-700 mb-6">
                    <motion.span
                      initial={{ scale: 0.8, opacity: 0.6 }}
                      animate={{ scale: [1, 1.45], opacity: [0.6, 0] }}
                      transition={{
                        duration: 1.8,
                        repeat: Infinity,
                        ease: "easeOut",
                      }}
                      className="absolute inset-0 rounded-full border border-stone-600/70"
                    />
                    <motion.span
                      initial={{ scale: 0, rotate: -45 }}
                      animate={{ scale: 1, rotate: 0 }}
                      transition={{
                        delay: 0.1,
                        type: "spring",
                        stiffness: 260,
                        damping: 16,
                      }}
                    >
                      <Check size={28} strokeWidth={1.5} className="text-stone-200" />
                    </motion.span>
                  </div>

                  <h3 className="font-cinzel text-2xl md:text-3xl uppercase tracking-wide text-white mb-3">
                    Thank you{firstName ? `, ${firstName}` : ""}.
                  </h3>
                  <p className="text-[11px] leading-relaxed tracking-[0.16em] text-stone-400 mb-7">
                    Your message is on its way. I&apos;ll get back to you shortly
                    at{" "}
                    <span className="text-stone-200 break-all">
                      {email.trim().toLowerCase()}
                    </span>
                    .
                  </p>

                  <button
                    type="button"
                    onClick={resetForm}
                    className="group inline-flex items-center gap-2 text-[10px] uppercase tracking-[0.3em] text-stone-500 hover:text-stone-200 transition-colors cursor-pointer"
                  >
                    <ArrowLeft
                      size={13}
                      className="transition-transform duration-300 group-hover:-translate-x-1"
                    />
                    Send another message
                  </button>
                </motion.div>
              ) : (
                <form
                  onSubmit={onSubmit}
                  noValidate
                  className="relative max-w-lg"
                >
                  <AnimatePresence mode="wait" custom={direction}>
                    <motion.div
                      key={step}
                      custom={direction}
                      initial={{ opacity: 0, x: direction * 24 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: direction * -24 }}
                      transition={{ duration: 0.25, ease: "easeOut" }}
                    >
                      {step === 1 && (
                        <div>
                          <div className="flex flex-col gap-1.5">
                            <div className="relative">
                              <textarea
                                name="message"
                                rows={6}
                                autoFocus
                                value={message}
                                maxLength={1000}
                                disabled={status === "loading"}
                                onChange={(e) => {
                                  setMessage(e.target.value);
                                  if (errors.message)
                                    setErrors((prev) => ({
                                      ...prev,
                                      message: undefined,
                                    }));
                                }}
                                onBlur={() => setErrors(validateStep(1))}
                                placeholder="Tell me about your project, idea, or question... (Please do not share any kind of personal details in any of the fields.)"
                                className={`${inputClass(
                                  Boolean(errors.message)
                                )} resize-none pr-16`}
                              />
                              <span className="absolute bottom-3 right-3 text-[9px] tracking-[0.15em] text-stone-700 pointer-events-none">
                                {message.length}/1000
                              </span>
                            </div>
                            {errors.message && (
                              <p className="text-[9px] uppercase tracking-[0.2em] text-red-600">
                                {errors.message}
                              </p>
                            )}
                          </div>
                        </div>
                      )}

                      {step === 2 && (
                        <div>
                          <div className="flex flex-col gap-1.5">
                            <label className="text-[9px] uppercase tracking-[0.3em] text-stone-700">
                              Name
                            </label>
                            <input
                              type="text"
                              name="name"
                              autoFocus
                              value={name}
                              maxLength={50}
                              disabled={status === "loading"}
                              onChange={(e) => {
                                setName(formatPascalCaseName(e.target.value));
                                if (errors.name)
                                  setErrors((prev) => ({
                                    ...prev,
                                    name: undefined,
                                  }));
                              }}
                              onBlur={() => setErrors(validateStep(2))}
                              placeholder="Your Name"
                              className={inputClass(Boolean(errors.name))}
                            />
                            {errors.name && (
                              <p className="text-[9px] uppercase tracking-[0.2em] text-red-600">
                                {errors.name}
                              </p>
                            )}
                          </div>
                        </div>
                      )}

                      {step === 3 && (
                        <div>
                          <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between gap-3">
                              <label className="text-[9px] uppercase tracking-[0.3em] text-stone-700">
                                Email
                              </label>
                              <span className="text-[8px] uppercase tracking-[0.2em] text-stone-700">
                                Gmail or Outlook
                              </span>
                            </div>
                            <input
                              type="email"
                              name="email"
                              autoFocus
                              value={email}
                              maxLength={254}
                              disabled={status === "loading"}
                              onChange={(e) => {
                                setEmail(e.target.value);
                                if (errors.email)
                                  setErrors((prev) => ({
                                    ...prev,
                                    email: undefined,
                                  }));
                              }}
                              onBlur={() => setErrors(validateStep(3))}
                              placeholder="yourname@gmail.com"
                              className={inputClass(Boolean(errors.email))}
                            />
                            {errors.email && (
                              <p className="text-[9px] uppercase tracking-[0.2em] text-red-600">
                                {errors.email}
                              </p>
                            )}
                          </div>
                        </div>
                      )}
                    </motion.div>
                  </AnimatePresence>

                  <div className="flex items-center justify-between gap-3 mt-7">
                    {step > 1 ? (
                      <button
                        type="button"
                        onClick={goBack}
                        disabled={status === "loading"}
                        className="group inline-flex items-center gap-2 text-[10px] uppercase tracking-[0.3em] text-stone-500 hover:text-stone-200 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <ArrowLeft
                          size={13}
                          className="transition-transform duration-300 group-hover:-translate-x-1"
                        />
                        Back
                      </button>
                    ) : (
                      <span />
                    )}

                    {step < 3 ? (
                      <ShimmerButton type="submit">
                        Continue
                        <ArrowRight
                          size={13}
                          className="transition-transform duration-300 group-hover:translate-x-1"
                        />
                      </ShimmerButton>
                    ) : (
                      <ShimmerButton
                        type="submit"
                        disabled={status === "loading"}
                        className="disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {status === "loading" ? (
                          <>
                            <LoaderCircle size={13} className="animate-spin" />
                            Sending...
                          </>
                        ) : (
                          <>
                            Send message
                            <Send size={13} />
                          </>
                        )}
                      </ShimmerButton>
                    )}
                  </div>

                  {status === "error" && (
                    <p className="mt-5 text-[9px] uppercase tracking-[0.3em] text-red-600">
                      {errorMsg}
                    </p>
                  )}
                </form>
              )}
            </motion.div>
          </div>
        </div>

        <div className="fixed w-96 h-96 bg-white/5 blur-3xl rounded-full -z-10 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none" />
      </div>
    </PageWrapper>
  );
}
