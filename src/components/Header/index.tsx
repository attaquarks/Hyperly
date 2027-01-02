import { Button, Label } from "@/components";
import { cn } from "@/lib/utils";
import { ArrowLeftIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";

interface HeaderProps {
  title: string;
  description: string;
  isMainTitle?: boolean;
  titleClassName?: string;
  descriptionClassName?: string;
  rightSlot?: React.ReactNode | null;
  showBorder?: boolean;
  className?: string;
  allowBackButton?: boolean;
}

export const Header = ({
  title,
  description,
  isMainTitle = false,
  titleClassName,
  descriptionClassName,
  rightSlot = null,
  showBorder = false,
  className,
  allowBackButton = false,
}: HeaderProps) => {
  const navigate = useNavigate();
  return (
    <div
      className={cn(
        `flex ${
          rightSlot ? "flex-row justify-between items-center" : "flex-col"
        } ${
          isMainTitle && (showBorder || !rightSlot)
            ? "header-rule pb-3"
            : ""
        }`,
        className
      )}
    >
      <div className="flex items-center gap-2">
        {allowBackButton && (
          <Button size="icon" variant="outline" onClick={() => navigate(-1)}>
            <ArrowLeftIcon className="size-3 transition-all duration-300 lg:size-4" />
          </Button>
        )}
        <div className="flex flex-col gap-1">
          <Label
            className={`${cn(
              "font-semibold line-clamp-1",
              isMainTitle
                ? "dashboard-title text-base lg:text-lg"
                : "text-xs transition-all duration-300 lg:text-sm"
            )} ${titleClassName}`}
          >
            {title}
          </Label>
          <p
            className={cn(
              `select-none text-muted-foreground leading-relaxed ${
                isMainTitle
                  ? "text-xs lg:text-[13px]"
                  : "text-[10px] transition-all duration-300 lg:text-xs"
              } ${descriptionClassName}`
            )}
          >
            {description}
          </p>
        </div>
      </div>
      {rightSlot}
    </div>
  );
};
