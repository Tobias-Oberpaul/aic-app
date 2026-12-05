import React from 'react';
import { createRoot } from 'react-dom/client';
import { TooltipProvider } from '@ui/components/ui/tooltip';
import { I18nProvider } from './i18n.jsx';
import { App } from './app.jsx';

createRoot(document.getElementById('root')).render(
  <I18nProvider><TooltipProvider delayDuration={300}><App /></TooltipProvider></I18nProvider>,
);
