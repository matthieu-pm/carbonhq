import { ChevronRight, CircleUserRound, Settings, UserRound } from "lucide-react";
import { useState } from "react";

import ShortcutKeys from "@/components/ShortcutKeys";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { UserProfile } from "@/lib/userProfile";
import { cn } from "@/lib/utils";

export function UserAvatar({ profile, className }: { profile: UserProfile; className?: string }) {
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const photo = profile.avatar !== failedPhoto ? profile.avatar : null;
  const initial = Array.from(profile.name)[0]?.toLocaleUpperCase();
  return (
    <span aria-hidden className={cn(
      "grid shrink-0 place-items-center overflow-hidden rounded-full font-medium text-muted-foreground",
      !photo && "bg-muted",
      className,
    )}>
      {photo ? <img src={photo} alt="" draggable={false}
        className="size-full rounded-full object-cover outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
        onError={() => setFailedPhoto(photo)} /> : initial || <UserRound className="size-1/2" strokeWidth={1.5} />}
    </span>
  );
}

export default function ProfileMenu({ profile, current, onOpen, onProfile, onSettings }: {
  profile: UserProfile;
  current?: "profile" | "settings";
  onOpen?: () => void;
  onProfile: () => void;
  onSettings: () => void;
}) {
  return (
    <DropdownMenu onOpenChange={open => { if (open) onOpen?.(); }}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="Profile menu"
              className={cn("size-9 transition-none hover:bg-sidebar-accent/50 dark:hover:bg-sidebar-accent/50 data-open:bg-sidebar-accent",
                current && "bg-sidebar-accent")}>
              <UserAvatar profile={profile} className="size-6 text-xs [&_svg]:size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">Profile menu</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="end" sideOffset={8} collisionPadding={8}
        className="w-56 p-1.5" aria-label="Profile menu">
        <DropdownMenuItem textValue="Profile" onSelect={onProfile} aria-current={current === "profile" ? "page" : undefined}
          className="gap-2.5 px-2 py-2">
          <UserAvatar profile={profile} className="size-7 text-xs" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{profile.name || "Your profile"}</span>
            <span className="block text-xs text-muted-foreground">Personal profile</span>
          </span>
          <ChevronRight className="size-3.5 text-muted-foreground" />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onProfile} className="gap-2.5 px-2 py-1.5">
          <CircleUserRound strokeWidth={1.6} />
          Profile
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onSettings} aria-current={current === "settings" ? "page" : undefined}
          className="gap-2.5 px-2 py-1.5">
          <Settings strokeWidth={1.6} />
          Settings
          <span className="ml-auto"><ShortcutKeys ids={["settings"]} /></span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
