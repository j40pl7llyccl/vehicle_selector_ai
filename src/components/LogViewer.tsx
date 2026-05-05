
import React, { useEffect, useState } from 'react';
import { logger, LogEntry } from '../utils/logger';
import { 
  Terminal, 
  Trash2, 
  X, 
  ChevronDown, 
  ChevronUp, 
  AlertCircle, 
  Info, 
  AlertTriangle,
  Bug
} from 'lucide-react';
import { clsx } from 'clsx';

export const LogViewer: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [filter, setFilter] = useState<'all' | 'info' | 'warn' | 'error' | 'debug'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    setLogs(logger.getLogs());
    const unsubscribe = logger.subscribe(newLogs => {
      setLogs(newLogs);
    });
    return unsubscribe;
  }, []);

  const filteredLogs = logs.filter(log => filter === 'all' || log.level === filter);

  if (!isOpen) return null;

  return (
    <div className="fixed bottom-0 right-0 w-full md:w-2/3 lg:w-[1400px] h-[200px] bg-white border-l border-t border-[#141414] shadow-[-10px_0_30px_rgba(0,0,0,0.1)] z-[100] flex flex-col animate-in slide-in-from-right duration-300">
      {/* Header */}
      <div className="p-4 bg-[#141414] text-[#E4E3E0] flex justify-between items-center">
        <div className="flex items-center gap-2">
          <Terminal size={18} />
          <h3 className="text-xs font-mono font-bold uppercase tracking-widest">System Logs</h3>
        </div>
        <div className="flex items-center gap-4">
          <button 
            onClick={() => logger.clear()}
            className="hover:text-red-400 transition-colors"
            title="Clear Logs"
          >
            <Trash2 size={16} />
          </button>
          <button 
            onClick={onClose}
            className="hover:text-white transition-colors"
          >
            <X size={20} />
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="p-2 border-b border-[#141414]/10 flex gap-2 overflow-x-auto bg-gray-50">
        {(['all', 'info', 'warn', 'error', 'debug'] as const).map(f => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={clsx(
              "px-3 py-1 text-[10px] font-mono uppercase border transition-colors",
              filter === f ? "bg-[#141414] text-white border-[#141414]" : "bg-white text-[#141414] border-[#141414]/20 hover:border-[#141414]"
            )}
          >
            {f} ({logs.filter(l => f === 'all' || l.level === f).length})
          </button>
        ))}
      </div>

      {/* Log List */}
      <div className="flex-1 overflow-y-auto font-mono text-[11px] divide-y divide-[#141414]/5">
        {filteredLogs.length === 0 ? (
          <div className="p-8 text-center opacity-30 italic">
            No logs found for filter: {filter}
          </div>
        ) : (
          filteredLogs.map(log => (
            <div 
              key={log.id} 
              className={clsx(
                "p-3 hover:bg-gray-50 transition-colors cursor-pointer",
                log.level === 'error' && "bg-red-50/30",
                log.level === 'warn' && "bg-orange-50/30"
              )}
              onClick={() => setExpandedId(expandedId === log.id ? null : log.id)}
            >
              <div className="flex gap-3">
                <div className="mt-0.5">
                  {log.level === 'error' && <AlertCircle size={14} className="text-red-600" />}
                  {log.level === 'warn' && <AlertTriangle size={14} className="text-orange-600" />}
                  {log.level === 'info' && <Info size={14} className="text-blue-600" />}
                  {log.level === 'debug' && <Bug size={14} className="text-purple-600" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between items-start mb-1">
                    <span className="text-[9px] opacity-40 uppercase">
                      {new Date(log.timestamp).toLocaleTimeString()}
                    </span>
                    {log.details && (
                      expandedId === log.id ? <ChevronUp size={14} /> : <ChevronDown size={14} />
                    )}
                  </div>
                  <p className={clsx(
                    "break-words font-medium",
                    log.level === 'error' && "text-red-700",
                    log.level === 'warn' && "text-orange-700"
                  )}>
                    {log.message}
                  </p>
                  
                  {expandedId === log.id && log.details && (
                    <div className="mt-3 p-3 bg-[#141414] text-[#E4E3E0] rounded overflow-x-auto">
                      <pre className="text-[10px]">
                        {JSON.stringify(log.details, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
