import React, { useEffect, useState } from 'react';
import { LiveManager } from './components/LiveManager';
import { ConnectionState } from './types';
import { Sparkles, Video, Lock, ExternalLink } from 'lucide-react';

export default function App() {
  const [apiKey, setApiKey] = useState<string | null>(process.env.API_KEY || null);
  const [connectionState, setConnectionState] = useState<ConnectionState>(ConnectionState.DISCONNECTED);

  useEffect(() => {
    // If env var is not set, try the AI Studio selector
    const checkKey = async () => {
      if (!apiKey && (window as any).aistudio) {
        const hasKey = await (window as any).aistudio.hasSelectedApiKey();
        if (hasKey) {
          // In the Studio environment, the key is injected into process.env after selection
          // We trigger a re-render or assume process.env.API_KEY is now readable if the environment reloads,
          // but strictly for this flow, we might just set a flag to true. 
          // However, the prompt says process.env.API_KEY will be available.
          // We'll trust the process.env flow primarily.
          if (process.env.API_KEY) setApiKey(process.env.API_KEY);
        }
      }
    };
    checkKey();
  }, [apiKey]);

  const handleSelectKey = async () => {
    if ((window as any).aistudio) {
      await (window as any).aistudio.openSelectKey();
      // Retry getting the key
      if (process.env.API_KEY) setApiKey(process.env.API_KEY);
      else {
          // Fallback: reload to pick up the injected env var if the framework requires it
          window.location.reload(); 
      }
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-200 flex flex-col font-sans selection:bg-blue-500/30">
      
      {/* Header */}
      <header className="border-b border-slate-800 bg-slate-900/50 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="p-2 bg-gradient-to-br from-blue-500 to-purple-600 rounded-lg">
              <Sparkles className="text-white" size={20} />
            </div>
            <h1 className="font-bold text-xl tracking-tight text-white">Gemini Live Lens</h1>
          </div>
          
          <div className="flex items-center gap-4 text-sm text-slate-400">
             <a href="https://ai.google.dev/gemini-api/docs" target="_blank" rel="noreferrer" className="hover:text-white transition-colors flex items-center gap-1">
               Docs <ExternalLink size={12}/>
             </a>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex flex-col items-center p-6 md:p-12 gap-8">
        
        <div className="text-center space-y-4 max-w-2xl">
          <h2 className="text-4xl md:text-5xl font-extrabold text-white tracking-tight">
            See the world with <br/>
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-purple-400">
              Multimodal Live API
            </span>
          </h2>
          <p className="text-slate-400 text-lg">
            Have a natural voice conversation. Ask <span className="text-white font-medium">"What do you see?"</span> and the AI will snap a photo to understand your context.
          </p>
        </div>

        {!apiKey ? (
          <div className="mt-8 p-8 border border-slate-800 bg-slate-900 rounded-2xl flex flex-col items-center gap-4 max-w-md w-full shadow-2xl">
            <div className="w-12 h-12 bg-slate-800 rounded-full flex items-center justify-center text-slate-400">
              <Lock size={24} />
            </div>
            <h3 className="text-xl font-semibold text-white">API Key Required</h3>
            <p className="text-center text-slate-400 mb-2">
              You need a paid API key to use the Gemini Live API with video capabilities.
            </p>
            <button 
              onClick={handleSelectKey}
              className="w-full py-3 px-4 bg-white text-slate-900 font-bold rounded-lg hover:bg-slate-200 transition-colors"
            >
              Select API Key
            </button>
            <a 
              href="https://ai.google.dev/gemini-api/docs/billing" 
              target="_blank" 
              rel="noreferrer"
              className="text-xs text-blue-400 hover:text-blue-300 underline"
            >
              Billing Information
            </a>
          </div>
        ) : (
          <LiveManager 
            apiKey={apiKey} 
            onStateChange={setConnectionState} 
          />
        )}
      </main>

      {/* Footer */}
      <footer className="py-6 text-center text-slate-600 text-sm">
        <p>Built with Gemini 2.5 Flash Native Audio Preview</p>
      </footer>
    </div>
  );
}