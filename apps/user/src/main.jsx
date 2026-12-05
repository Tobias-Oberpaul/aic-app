import React from 'react';
import { createRoot } from 'react-dom/client';
import { TooltipProvider } from '@ui/components/ui/tooltip';
import { App } from './app.jsx';

createRoot(document.getElementById('root')).render(
  <TooltipProvider delayDuration={300}><App /></TooltipProvider>,
);
