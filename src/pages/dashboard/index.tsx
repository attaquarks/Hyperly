import { useMemo } from "react";
import moment from "moment";
import { useNavigate } from "react-router-dom";
import {
  ArrowUpRightIcon,
  AudioLinesIcon,
  BotIcon,
  MessagesSquareIcon,
  MessageSquareTextIcon,
  SettingsIcon,
  SparklesIcon,
  WandSparklesIcon,
} from "lucide-react";
import { Button } from "@/components";
import { useHistory } from "@/hooks";
import { PageLayout } from "@/layouts";

type MetricTone = "blue" | "teal" | "violet" | "amber" | "coral";

const MetricCard = ({
  label,
  value,
  hint,
  tone,
  icon: Icon,
}: {
  label: string;
  value: string | number;
  hint: string;
  tone: MetricTone;
  icon: React.ElementType;
}) => (
  <div className={`metric-card metric-${tone} p-5`}>
    <div className="flex items-start justify-between gap-3">
      <div>
        <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
          {label}
        </p>
        <p className="dashboard-title mt-2 text-2xl font-semibold tabular-nums">
          {value}
        </p>
        <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p>
      </div>
      <span className="icon-tile text-brand">
        <Icon className="size-4" />
      </span>
    </div>
  </div>
);

const QUICK_LINKS = [
  {
    label: "Chats",
    hint: "Browse every conversation",
    href: "/chats",
    icon: MessagesSquareIcon,
    tone: "text-brand",
  },
  {
    label: "System prompts",
    hint: "Shape the assistant's voice",
    href: "/system-prompts",
    icon: WandSparklesIcon,
    tone: "text-brand-3",
  },
  {
    label: "Audio",
    hint: "Devices, sensitivity and AEC",
    href: "/audio",
    icon: AudioLinesIcon,
    tone: "text-brand-2",
  },
  {
    label: "AI Provider",
    hint: "Connect models and STT",
    href: "/dev-space",
    icon: BotIcon,
    tone: "text-warm",
  },
] as const;

const Dashboard = () => {
  const conversations = useHistory();
  const navigate = useNavigate();
  const list = conversations.conversations;

  const stats = useMemo(() => {
    const messages = list.reduce(
      (total, conversation) => total + (conversation.messages?.length ?? 0),
      0
    );
    const days = Array.from({ length: 7 }, (_, index) =>
      moment().subtract(6 - index, "days")
    );
    const activity = days.map((day) => ({
      label: day.format("dd"),
      count: list.filter((conversation) =>
        moment(conversation.updatedAt).isSame(day, "day")
      ).length,
    }));
    const activeDays = activity.filter((day) => day.count > 0).length;
    const last = list.reduce<number | null>((latest, conversation) => {
      if (latest === null || conversation.updatedAt > latest) {
        return conversation.updatedAt;
      }
      return latest;
    }, null);
    return {
      messages,
      activity,
      activeDays,
      lastActivity: last ? moment(last).fromNow() : "No chats yet",
    };
  }, [list]);

  const peak = Math.max(1, ...stats.activity.map((day) => day.count));

  return (
    <PageLayout
      title="Dashboard"
      description="Your quiet command center for Hyperly."
    >
      <div className="grid gap-4 lg:grid-cols-[1.45fr_1fr]">
        <section className="glass-panel overflow-hidden p-6">
          <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.18em] text-brand-2">
            <SparklesIcon className="size-3.5" />
            Workspace overview
          </div>
          <h2 className="dashboard-title mt-3 text-2xl font-semibold">
            Welcome back
          </h2>
          <p className="mt-2 max-w-lg text-sm leading-relaxed text-muted-foreground">
            Ask, listen, and keep your meetings organized. Jump into the
            overlay with your shortcut or pick up a conversation below.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button
              type="button"
              className="gap-2"
              onClick={() => navigate("/chats")}
            >
              <MessagesSquareIcon className="size-4" />
              Browse chats
            </Button>
            <Button
              type="button"
              variant="outline"
              className="gap-2"
              onClick={() => navigate("/settings")}
            >
              <SettingsIcon className="size-4" />
              App settings
            </Button>
          </div>
        </section>

        <section className="glass-panel flex flex-col justify-between gap-4 p-6">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
              Last 7 days
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Conversation activity
            </p>
          </div>
          <div className="flex h-24 items-end gap-2">
            {stats.activity.map((day, index) => (
              <div
                key={index}
                className="flex flex-1 flex-col items-center gap-1.5"
              >
                <div className="flex h-16 w-full items-end justify-center">
                  <div
                    className="activity-bar w-full max-w-[18px]"
                    style={{
                      height: `${Math.max(6, (day.count / peak) * 100)}%`,
                      opacity: day.count ? 1 : 0.25,
                    }}
                    title={`${day.count} conversation${
                      day.count === 1 ? "" : "s"
                    }`}
                  />
                </div>
                <span className="text-[10px] text-muted-foreground">
                  {day.label}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Conversations"
          value={list.length}
          hint="Saved in your history"
          tone="blue"
          icon={MessagesSquareIcon}
        />
        <MetricCard
          label="Messages"
          value={stats.messages}
          hint="Across all conversations"
          tone="teal"
          icon={MessageSquareTextIcon}
        />
        <MetricCard
          label="Active days"
          value={stats.activeDays}
          hint="In the last 7 days"
          tone="violet"
          icon={AudioLinesIcon}
        />
        <MetricCard
          label="Last activity"
          value={stats.lastActivity}
          hint="Most recent conversation"
          tone="amber"
          icon={SparklesIcon}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {QUICK_LINKS.map((link) => (
          <button
            key={link.href}
            type="button"
            onClick={() => navigate(link.href)}
            className="glass-card glass-card-interactive group flex flex-col gap-3 p-5 text-left"
          >
            <div className="flex items-start justify-between gap-3">
              <span className={`icon-tile ${link.tone}`}>
                <link.icon className="size-4" />
              </span>
              <ArrowUpRightIcon className="size-4 text-muted-foreground transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-foreground" />
            </div>
            <div>
              <p className="text-sm font-medium">{link.label}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {link.hint}
              </p>
            </div>
          </button>
        ))}
      </div>
    </PageLayout>
  );
};

export default Dashboard;
