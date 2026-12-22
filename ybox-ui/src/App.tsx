import { AppShell } from "./components/layout/AppShell";
import { useI18nDom } from "./i18n";

export default function App() {
  useI18nDom();
  return <AppShell />;
}

