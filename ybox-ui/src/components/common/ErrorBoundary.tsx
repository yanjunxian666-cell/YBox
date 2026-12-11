import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { Button } from "../ui/Button";

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode; label?: string }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("YBox render error", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-background p-8 text-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-danger/30 bg-danger-soft text-danger">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <div>
          <h3 className="text-sm font-semibold">{this.props.label ?? "当前页面"}加载失败</h3>
          <p className="mt-1 max-w-lg text-xs leading-5 text-muted-foreground">{error.message}</p>
        </div>
        <Button onClick={() => this.setState({ error: null })}>
          <RotateCcw className="h-3.5 w-3.5" />重试
        </Button>
      </div>
    );
  }
}

