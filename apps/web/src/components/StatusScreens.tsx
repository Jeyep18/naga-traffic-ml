import { AlertTriangle, MonitorOff, RefreshCw } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export function LoadingScreen() {
  return (
    <main className="flex h-full w-full items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md border-border bg-card shadow-sm">
        <CardHeader>
          <CardTitle className="text-lg">Loading Naga City 3D world</CardTitle>
          <CardDescription>
            Fetching Centro, Panganiban Drive, Magsaysay Ave, and Balatas road &amp; building data.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
        </CardContent>
        <CardFooter className="text-xs text-muted-foreground">
          Map data © OpenStreetMap contributors (ODbL)
        </CardFooter>
      </Card>
    </main>
  );
}

interface ErrorScreenProps {
  message: string;
  onRetry: () => void;
}

export function ErrorScreen({ message, onRetry }: ErrorScreenProps) {
  return (
    <main className="flex h-full w-full items-center justify-center overflow-y-auto bg-background p-4">
      <Card className="w-full max-w-md border-border bg-card shadow-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <AlertTriangle className="size-5 text-destructive" aria-hidden="true" />
            Map data could not be loaded
          </CardTitle>
          <CardDescription>
            The Naga district files failed to download or did not match the expected schema.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Error details</AlertTitle>
            <AlertDescription className="max-h-48 overflow-y-auto break-words">
              {message}
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter className="flex justify-end gap-2">
          <Button onClick={onRetry} className="min-h-11">
            <RefreshCw data-icon="inline-start" aria-hidden="true" />
            Retry loading map
          </Button>
        </CardFooter>
      </Card>
    </main>
  );
}

interface WebGLFallbackScreenProps {
  reason: "unavailable" | "context_lost";
  onReload: () => void;
}

export function WebGLFallbackScreen({ reason, onReload }: WebGLFallbackScreenProps) {
  return (
    <main className="flex h-full w-full items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md border-border bg-card shadow-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <MonitorOff className="size-5 text-destructive" aria-hidden="true" />
            {reason === "context_lost"
              ? "3D graphics context was lost"
              : "WebGL 2 is not available"}
          </CardTitle>
          <CardDescription>
            Naga Traffic Sandbox renders the city road network using WebGL 2 3D graphics.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
          <p>
            {reason === "context_lost"
              ? "Your GPU driver or mobile browser reclaimed the WebGL context. Reloading usually restores the view."
              : "Enable hardware acceleration in your browser settings or try a modern Chrome, Firefox, Edge, or Android browser supporting WebGL 2."}
          </p>
        </CardContent>
        <CardFooter className="flex justify-end">
          <Button onClick={onReload} className="min-h-11">
            <RefreshCw data-icon="inline-start" aria-hidden="true" />
            Reload page
          </Button>
        </CardFooter>
      </Card>
    </main>
  );
}
