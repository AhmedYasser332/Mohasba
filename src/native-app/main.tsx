import '@fontsource-variable/readex-pro';
import '../app/globals.css';
import '../app/ux-tooltips.css';
import '../app/ux-actions-dialogs.css';
import '../app/ux-v21.css';
import '../app/ux-compact-now.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MohasbaAppShell } from '@/client/components/app-shell';
import { bootstrapCapacitorRuntime } from '@/client/runtime/capacitor';
import { bootstrapTauriRuntime } from '@/client/runtime/tauri';
import { MohasbaProvider } from '@/client/store/mohasba-provider';

bootstrapTauriRuntime();
bootstrapCapacitorRuntime();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <MohasbaProvider>
        <MohasbaAppShell />
      </MohasbaProvider>
    </StrictMode>,
  );
}
