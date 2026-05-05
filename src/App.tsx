/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useCallback } from 'react';
import { GoogleGenAI } from "@google/genai";
import { useDropzone } from 'react-dropzone';
import { 
  Car, 
  Upload, 
  CheckCircle2, 
  AlertCircle, 
  Loader2, 
  ChevronRight,
  Trash2,
  Image as ImageIcon,
  Check,
  BarChart3,
  AlertTriangle,
  RefreshCw,
  Terminal
} from 'lucide-react';
import { logger } from './utils/logger';
import { LogViewer } from './components/LogViewer';
import { resizeImage, combineImagesResized } from './utils/imageUtils';

import { 
  PieChart,
  Pie,
  Cell,
  Tooltip,
  ResponsiveContainer
} from 'recharts';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// --- Types ---

interface ImageFile {
  id: string;
  file: File;
  preview: string;
  folder: 'B' | 'C';
  serial: string;
  guardId: string;
  status: string;
}

interface ComparisonResult {
  winner: 'B' | 'C' | 'None';
  reason: string;
  confidence: number;
}

interface ModelConfig {
  type: 'gemini' | 'ollama';
  name: string;
  ollamaUrl?: string;
}

interface ImagePair {
  id: string;
  serial: string;
  imageB: ImageFile | null;
  imageC: ImageFile | null;
  result: ComparisonResult | null;
  result2: ComparisonResult | null;
  hasConflict: boolean;
  isLowConfidence: boolean;
  suggestedWinner: 'B' | 'C' | 'None' | 'Ambiguous';
  loading: boolean;
  error: string | null;
}

// --- Gemini Service ---

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3,
  initialDelay: number = 2000
): Promise<T> {
  let delay = initialDelay;
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (error: any) {
      const errorMsg = error?.message || String(error);
      const isQuotaError = errorMsg.includes('RESOURCE_EXHAUSTED') || error?.status === 429 || errorMsg.includes('429');
      
      if (isQuotaError && i < maxRetries - 1) {
        console.warn(`Quota exceeded (429), retrying in ${delay}ms... (Attempt ${i + 1}/${maxRetries})`);
        await sleep(delay);
        delay *= 2; // Exponential backoff
        continue;
      }
      throw error;
    }
  }
  throw new Error('Max retries reached');
}

async function compareImages(imageB: string, imageC: string, modelName: string = "gemini-2.5-flash", serial?: string): Promise<ComparisonResult> {
  // 加入這行檢查：
  if (!ai) {
    logger.error("Gemini API Key missing");
    throw new Error("尚未設定 Gemini API Key！請檢查 .env 檔案並重啟伺服器。");
  }
  
  logger.info(`Gemini Analysis Started: ${serial || 'Unknown pair'}`, { model: modelName });

  return retryWithBackoff(async () => {
    const model = modelName;
    
    const prompt = `
      您是一位專業的車輛照片檢核員。您的任務是檢核「資料夾 B」的照片。
      
      檢核邏輯：
      1. 首先檢查「資料夾 B」的照片是否清楚（車體完整、車牌清晰、無多餘車輛干擾）。
      2. 如果「資料夾 B」的照片不夠清楚，請檢查「資料夾 C」的照片是否更清楚。
      3. 如果「資料夾 C」的照片明顯優於「資料夾 B」，請選擇「C」作為替換。
      4. 如果兩張都不清楚，請選擇車體或車牌露出較多、較易辨識的那一張。
      
      請以 JSON 格式回覆：
      {
        "winner": "B" | "C" | "None",
        "reason": "請說明為什麼選擇這一張，或為什麼需要替換 (繁體中文)",
        "confidence": 0.0 to 1.0
      }
    `;

    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          parts: [
            { text: prompt },
            { inlineData: { mimeType: "image/jpeg", data: imageB.split(',')[1] } },
            { inlineData: { mimeType: "image/jpeg", data: imageC.split(',')[1] } }
          ]
        }
      ],
      config: {
        responseMimeType: "application/json"
      }
    });

    const resultText = response.text;
    const result = JSON.parse(resultText);
    logger.info(`Gemini Analysis Success: ${serial || 'Unknown pair'}`, result);
    return result;
  });
}

async function compareImagesOllama(combinedBase64: string, host: string, model: string, serial?: string): Promise<ComparisonResult> {
  logger.info(`Ollama Analysis Started (Inference): ${serial || 'Unknown pair'}`, { host, model });

  const prompt = `
    您是一位專業的車輛照片檢核員。這是一張拼接後的圖片：
    - 左側標有序號或標籤的部分為「資料夾 B」的照片。
    - 右側標有序號或標籤的部分為「資料夾 C」的照片。
    
    您的任務是檢核「資料夾 B」的照片。
    
    檢核邏輯：
    1. 首先檢查左半部「資料夾 B」的照片是否清楚（車體完整、車牌清晰、無多餘車輛干擾）。
    2. 如果「資料夾 B」的照片不夠清楚，請檢查右半部「資料夾 C」的照片是否更清楚。
    3. 如果右半部的照片明顯優於左半部，請選擇「C」作為替換。
    4. 如果兩張都不清楚，請選擇車體或車牌露出較多、較易辨識的那一張。
    
    請務必以 JSON 格式回覆，格式如下：
    {
      "winner": "B" | "C" | "None",
      "reason": "請說明為什麼選擇這一張，或為什麼需要替換 (繁體中文)",
      "confidence": 0.0 to 1.0
    }
  `;

  try {
    const response = await fetch(`${host}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model,
        messages: [
          {
            role: 'user',
            content: prompt,
            images: [combinedBase64.split(',')[1]]
          }
        ],
        stream: false,
        format: 'json'
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      if (response.status === 404) {
        throw new Error(`Ollama 找不到模型 "${model}"。請確認已下載該模型。請在終端機執行：'ollama pull ${model}'`);
      }
      throw new Error(`Ollama 錯誤 (${response.status}): ${errorText}`);
    }
    
    const data = await response.json();
    const result = JSON.parse(data.message.content);
    logger.info(`Ollama Analysis Success: ${serial || 'Unknown pair'}`, result);
    return result;
  } catch (error: any) {
    logger.error(`Ollama Analysis Failed: ${serial || 'Unknown pair'}`, { error: error.message || error });
    console.error("Ollama Analysis Failed:", error);

    // Transform error message to be more readable for the UI
    const errorMsg = error?.message || String(error);
    if (errorMsg.includes('Failed to fetch') || errorMsg.includes('NetworkError')) {
      throw new Error(`無法連線至 Ollama (${host})。請確認 Ollama 已啟動，且已設定 OLLAMA_ORIGINS="*"`);
    }
    
    // Specific hint for missing vision capability
    if (errorMsg.includes('missing data required for image input') || errorMsg.includes('does not support image')) {
      throw new Error(`Ollama 錯誤: 模型 "${model}" 不支援圖片分析。請確保您下載的是視覺版本 (例如: llama3.2-vision 或 llava)，並執行 'ollama pull ${model}'`);
    }

    // Specific hint for Memory OOM
    if (errorMsg.includes('requires more system memory')) {
      throw new Error(`Ollama 記憶體不足: 模型 "${model}" 需要更多記憶體 (${errorMsg.match(/([\d.]+ GiB)/g)?.[0] || '較大'})，但系統僅剩 ${errorMsg.match(/([\d.]+ GiB)/g)?.[1] || '不足'}。請更換為較小的模型 (如 Gemma-3-4B 或 LLaVA-Phi-3)。`);
    }
    
    throw new Error(errorMsg);
  }
}

async function compareImagesOllamaLegacy(imageB: string, imageC: string, host: string, model: string, serial?: string): Promise<ComparisonResult> {
  logger.info(`Ollama Analysis Started (Legacy API): ${serial || 'Unknown pair'}`, { host, model });

  const prompt = `
    您是一位專業的車輛照片檢核員。您的任務是檢核「資料夾 B」的照片。
    
    檢核邏輯：
    1. 首先檢查「資料夾 B」的照片是否清楚（車體完整、車牌清晰、無多餘車輛干擾）。
    2. 如果「資料夾 B」的照片不夠清楚，請檢查「資料夾 C」的照片是否更清楚。
    3. 如果「資料夾 C」的照片明顯優於「資料夾 B」，請選擇「C」作為替換。
    4. 如果兩張都不清楚，請選擇車體或車牌露出較多、較易辨識的那一張。
    
    請務必以 JSON 格式回覆，格式如下：
    {
      "winner": "B" | "C" | "None",
      "reason": "請說明為什麼選擇這一張，或為什麼需要替換 (繁體中文)",
      "confidence": 0.0 to 1.0
    }
  `;

  try {
    const response = await fetch(`${host}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model,
        messages: [
          {
            role: 'user',
            content: prompt,
            images: [imageB.split(',')[1], imageC.split(',')[1]]
          }
        ],
        stream: false,
        format: 'json'
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Ollama 錯誤 (${response.status}): ${errorText}`);
    }
    
    const data = await response.json();
    const result = JSON.parse(data.message.content);
    return result;
  } catch (error: any) {
    const errorMsg = error?.message || String(error);
    if (errorMsg.includes('requires more system memory')) {
      logger.error(`Ollama Memory Error: ${serial || 'Unknown pair'}`, { error: errorMsg });
      throw new Error(`Ollama 記憶體不足: 模型 "${model}" 過大。請在設定中切換至較小的模型。`);
    }
    logger.error(`Ollama Legacy Analysis Failed: ${serial || 'Unknown pair'}`, { error: errorMsg });
    throw error;
  }
}


// --- Components ---

export default function App() {
  const [pairs, setPairs] = useState<ImagePair[]>([]);
  const [isAnalyzingAll, setIsAnalyzingAll] = useState(false);
  
  // Model Configuration
  const [model1, setModel1] = useState<ModelConfig>({ type: 'gemini', name: 'gemini-2.5-flash' });
  const [model2, setModel2] = useState<ModelConfig>({ type: 'gemini', name: 'gemini-3.1-pro-preview' });
  const [ollamaHost, setOllamaHost] = useState(window.location.origin + '/api/ollama');
  const [ollamaModel1Name, setOllamaModel1Name] = useState('samuser3/Gemma-3-4B-VL-it-Gemini-Pro:latest');
  const [ollamaModel2Name, setOllamaModel2Name] = useState('benzie/llava-phi-3:latest');
  const [availableOllamaModels, setAvailableOllamaModels] = useState<string[]>([]);
  const [isFetchingModels, setIsFetchingModels] = useState(false);
  const [useOllamaStitching, setUseOllamaStitching] = useState(true);
  const [uploadedModelFile, setUploadedModelFile] = useState<File | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isLogOpen, setIsLogOpen] = useState(false);
  const [isFastMode, setIsFastMode] = useState(true); // Default to true for laptops

  const fetchOllamaModels = useCallback(async () => {
    setIsFetchingModels(true);
    try {
      const response = await fetch(`${ollamaHost}/api/tags`);
      if (response.ok) {
        const data = await response.json();
        const names = data.models.map((m: any) => m.name);
        setAvailableOllamaModels(names);
        logger.info("Fetched available Ollama models", { count: names.length });
      }
    } catch (error) {
      logger.error("Failed to fetch Ollama models", { error });
    } finally {
      setIsFetchingModels(false);
    }
  }, [ollamaHost]);

  React.useEffect(() => {
    fetchOllamaModels();
  }, [fetchOllamaModels]);


  const parseFileName = (fileName: string) => {
    // Rule: 警衛對號_流水帳_對or錯 (e.g. 1_0063689799M_NO)
    const nameWithoutExt = fileName.split('.').slice(0, -1).join('.');
    const parts = nameWithoutExt.split('_');
    const result = {
      guardId: parts[0] || 'Unknown',
      serial: parts[1] || nameWithoutExt, // Fallback to full name if no underscore
      status: parts[2] || 'Unknown'
    };
    logger.debug(`Parsed filename: ${fileName}`, result);
    return result;
  };

  const onDropB = useCallback((acceptedFiles: File[]) => {
    setPairs(prev => {
      const updated = [...prev];
      acceptedFiles.forEach(file => {
        const { guardId, serial, status } = parseFileName(file.name);
        const fileB: ImageFile = {
          id: Math.random().toString(36).substring(7),
          file,
          preview: URL.createObjectURL(file),
          folder: 'B',
          serial,
          guardId,
          status
        };

        const existingPair = updated.find(p => p.serial === serial);
        if (existingPair) {
          existingPair.imageB = fileB;
        } else {
          updated.push({
            id: Math.random().toString(36).substring(7),
            serial,
            imageB: fileB,
            imageC: null,
            result: null,
            loading: false,
            error: null
          });
        }
      });
      return updated;
    });
  }, []);

  const onDropC = useCallback((acceptedFiles: File[]) => {
    setPairs(prev => {
      const updated = [...prev];
      acceptedFiles.forEach(file => {
        const { guardId, serial, status } = parseFileName(file.name);
        const fileC: ImageFile = {
          id: Math.random().toString(36).substring(7),
          file,
          preview: URL.createObjectURL(file),
          folder: 'C',
          serial,
          guardId,
          status
        };

        const existingPair = updated.find(p => p.serial === serial);
        if (existingPair) {
          existingPair.imageC = fileC;
        } else {
          updated.push({
            id: Math.random().toString(36).substring(7),
            serial,
            imageB: null,
            imageC: fileC,
            result: null,
            loading: false,
            error: null
          });
        }
      });
      return updated;
    });
  }, []);

  const { getRootProps: getRootB, getInputProps: getInputB, isDragActive: isDragB } = useDropzone({ 
    onDrop: onDropB,
    accept: { 'image/*': [] },
    multiple: true
  } as any);

  const { getRootProps: getRootC, getInputProps: getInputC, isDragActive: isDragC } = useDropzone({ 
    onDrop: onDropC,
    accept: { 'image/*': [] },
    multiple: true
  } as any);

  const onDropModel = useCallback((acceptedFiles: File[]) => {
    if (acceptedFiles.length > 0) {
      setUploadedModelFile(acceptedFiles[0]);
      // If a model is uploaded, we might want to automatically set the model name
      const fileName = acceptedFiles[0].name.split('.')[0];
      setOllamaModel1Name(fileName);
    }
  }, []);

  const { getRootProps: getRootModel, getInputProps: getInputModel, isDragActive: isDragModel } = useDropzone({
    onDrop: onDropModel,
    accept: { '.gguf': [], '.bin': [] },
    multiple: false
  } as any);

  const fileToBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = error => reject(error);
    });
  };

  const analyzePair = async (pairId: string) => {
    const pair = pairs.find(p => p.id === pairId);
    if (!pair || !pair.imageB || !pair.imageC) return;

    setPairs(prev => prev.map(p => p.id === pairId ? { ...p, loading: true, error: null } : p));

    let urlB = '';
    let urlC = '';

    try {
      logger.info(`Pair Analysis Started: ${pair.serial} (Optimizing images...)`);

      // Use Object URLs for much better performance/memory than Base64
      urlB = URL.createObjectURL(pair.imageB.file);
      urlC = URL.createObjectURL(pair.imageC.file);

      // Resize images before processing (Dynamically adjust based on Fast Mode)
      const targetWidth = isFastMode ? 640 : 1024;
      const [resizedB, resizedC] = await Promise.all([
        resizeImage(urlB, targetWidth),
        resizeImage(urlC, targetWidth)
      ]);

      const runModel = async (config: ModelConfig, ollamaNameOverride: string) => {
        if (config.type === 'gemini') {
          return compareImages(resizedB, resizedC, config.name, pair.serial);
        } else {
          if (useOllamaStitching) {
            // Use specialized combined resize (Small width for faster processing)
            const stitched = await combineImagesResized(urlB, urlC, 640);
            return compareImagesOllama(stitched, ollamaHost, ollamaNameOverride, pair.serial);
          } else {
            return compareImagesOllamaLegacy(resizedB, resizedC, ollamaHost, ollamaNameOverride, pair.serial);
          }
        }
      };

      logger.info(`Pair Analysis Started: ${pair.serial}`);


      // Dual model verification
      const [result1, result2] = await Promise.all([
        runModel(model1, ollamaModel1Name),
        runModel(model2, ollamaModel2Name)
      ]);
      
      const avgConfidence = (result1.confidence + result2.confidence) / 2;
      const isLowConfidence = avgConfidence < 0.7;
      const hasConflict = result1.winner !== result2.winner || isLowConfidence;
      
      // Weighted Score Logic
      const scoreB = (result1.winner === 'B' ? result1.confidence : 0) + 
                     (result2.winner === 'B' ? result2.confidence : 0);
      const scoreC = (result1.winner === 'C' ? result1.confidence : 0) + 
                     (result2.winner === 'C' ? result2.confidence : 0);
      
      let suggestedWinner: 'B' | 'C' | 'None' | 'Ambiguous' = 'Ambiguous';
      
      if (scoreB > scoreC && scoreB >= 0.5) suggestedWinner = 'B';
      else if (scoreC > scoreB && scoreC >= 0.5) suggestedWinner = 'C';
      else if (result1.winner === 'None' && result2.winner === 'None') suggestedWinner = 'None';
      else suggestedWinner = 'Ambiguous';
      
      // If models agree but low confidence, we still label the winner but maybe add caution
      
      setPairs(prev => prev.map(p => p.id === pairId ? { 
        ...p, 
        result: result1, 
        result2: result2,
        hasConflict,
        isLowConfidence,
        suggestedWinner,
        loading: false 
      } : p));
      
      logger.info(`Pair Analysis Finished: ${pair.serial}`, { 
        winner1: result1.winner, 
        winner2: result2.winner, 
        hasConflict 
      });
    } catch (err: any) {
      const errorMsg = err?.message || String(err);
      logger.error(`Pair Analysis Error: ${pair.serial}`, { error: errorMsg });
      const isQuota = errorMsg.includes('RESOURCE_EXHAUSTED') || errorMsg.includes('429');

      setPairs(prev => prev.map(p => p.id === pairId ? { 
        ...p, 
        loading: false, 
        error: isQuota ? "配額已滿 (429)，請稍後再試" : "分析失敗" 
      } : p));
    } finally {
      // Very Important: Clean up to prevent memory leaks
      if (urlB) URL.revokeObjectURL(urlB);
      if (urlC) URL.revokeObjectURL(urlC);
    }
  };

  const analyzeAll = async () => {
    setIsAnalyzingAll(true);
    const readyPairs = pairs.filter(p => p.imageB && p.imageC);
    
    // Concurrency optimization: Process multiple pairs at once
    // Reduced to 1 for laptops to avoid VRAM/GPU bottleneck
    const CONCURRENCY = isFastMode ? 1 : 2;
    for (let i = 0; i < readyPairs.length; i += CONCURRENCY) {
      const chunk = readyPairs.slice(i, i + CONCURRENCY);
      logger.info(`Batch processing pairs: ${i + 1} to ${Math.min(i + CONCURRENCY, readyPairs.length)}`);
      await Promise.all(chunk.map(pair => analyzePair(pair.id)));
      
      // Delay between batches to avoid rate limits
      // Minimal delay between batches
      if (i + CONCURRENCY < readyPairs.length) {
        await sleep(200); 
      }
    }
    setIsAnalyzingAll(false);
  };

  const removePair = (id: string) => {
    setPairs(prev => prev.filter(p => p.id !== id));
  };

  const clearAll = () => {
    setPairs([]);
  };

  const stats = {
    keepB: pairs.filter(p => p.result?.winner === 'B' && !p.hasConflict).length,
    replaceWithC: pairs.filter(p => p.result?.winner === 'C' && !p.hasConflict).length,
    none: pairs.filter(p => p.result?.winner === 'None' && !p.hasConflict).length,
    conflicts: pairs.filter(p => p.hasConflict).length,
    total: pairs.length,
    analyzed: pairs.filter(p => p.result).length,
    suggestedBInConflict: pairs.filter(p => p.hasConflict && p.suggestedWinner === 'B').length,
    suggestedCInConflict: pairs.filter(p => p.hasConflict && p.suggestedWinner === 'C').length
  };

  const chartData = [
    { name: 'Keep B', value: stats.keepB, color: '#22c55e' },
    { name: 'Replace C', value: stats.replaceWithC, color: '#f97316' },
    { name: 'Manual Verification', value: stats.conflicts, color: '#ef4444' },
    { name: 'No Action', value: stats.none, color: '#94a3b8' },
  ];

  return (
    <div className="min-h-screen bg-[#E4E3E0] text-[#141414] font-sans selection:bg-[#141414] selection:text-[#E4E3E0]">
      {/* Header */}
      <header className="border-b border-[#141414] p-6 flex justify-between items-center bg-white/80 backdrop-blur-md sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-[#141414] rounded-full flex items-center justify-center text-[#E4E3E0]">
            <Car size={24} />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight uppercase">Vehicle Photo Selector</h1>
            <p className="text-[11px] font-mono opacity-50 uppercase tracking-widest">Dual-Model Verification System</p>
          </div>
        </div>
        
        <div className="flex gap-4">
          <button 
            onClick={() => setIsSettingsOpen(!isSettingsOpen)}
            className="px-4 py-2 text-xs font-mono border border-[#141414] hover:bg-[#141414] hover:text-[#E4E3E0] transition-colors uppercase flex items-center gap-2"
          >
            <RefreshCw size={14} className={cn(isSettingsOpen && "rotate-180 transition-transform")} />
            Model Settings
          </button>
          
          <button 
            onClick={() => setIsLogOpen(true)}
            className="px-4 py-2 text-xs font-mono border border-[#141414] hover:bg-[#141414] hover:text-[#E4E3E0] transition-colors uppercase flex items-center gap-2"
          >
            <Terminal size={14} />
            Logs
          </button>

          {pairs.length > 0 && (
            <button 
              onClick={clearAll}
              className="px-4 py-2 text-xs font-mono border border-[#141414] hover:bg-[#141414] hover:text-[#E4E3E0] transition-colors uppercase"
            >
              Clear All
            </button>
          )}
        </div>
      </header>

      <main className="p-6 max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Sidebar */}
        <div className="lg:col-span-4 space-y-6">
          {/* Model Configuration Panel */}
          {isSettingsOpen && (
            <div className="border border-[#141414] p-6 bg-white shadow-[4px_4px_0px_0px_rgba(20,20,20,1)] animate-in slide-in-from-left duration-300">
              <h2 className="text-xs font-mono uppercase font-bold mb-4 flex items-center gap-2">
                <RefreshCw size={14} /> Model Configuration
              </h2>
              
              <div className="space-y-4">
                <div>
                  <label className="text-[10px] font-mono uppercase opacity-50 block mb-1">Verification Model 1</label>
                  <select 
                    value={`${model1.type}:${model1.name}`}
                    onChange={(e) => {
                      const [type, name] = e.target.value.split(':');
                      setModel1({ type: type as any, name });
                    }}
                    className="w-full p-2 border border-[#141414] text-xs font-mono bg-transparent"
                  >
                    <option value="gemini:gemini-2.5-flash">Gemini 2.5 Flash</option>
                    <option value="gemini:gemini-3.1-pro-preview">Gemini 3.1 Pro</option>
                    <option value="ollama:custom">Ollama (Local)</option>
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-mono uppercase opacity-50 block mb-1">Verification Model 2</label>
                  <select 
                    value={`${model2.type}:${model2.name}`}
                    onChange={(e) => {
                      const [type, name] = e.target.value.split(':');
                      setModel2({ type: type as any, name });
                    }}
                    className="w-full p-2 border border-[#141414] text-xs font-mono bg-transparent"
                  >
                    <option value="gemini:gemini-2.5-flash">Gemini 2.5 Flash</option>
                    <option value="gemini:gemini-3.1-pro-preview">Gemini 3.1 Pro</option>
                    <option value="ollama:custom">Ollama (Local)</option>
                  </select>
                </div>

                {(model1.type === 'ollama' || model2.type === 'ollama') && (
                  <div className="pt-4 border-t border-[#141414]/10 space-y-4">
                    <p className="text-[10px] font-mono uppercase font-bold text-neutral-500">Ollama Settings</p>
                    
                    <div>
                      <label className="text-[10px] font-mono uppercase opacity-50 block mb-1">API Host</label>
                      <input 
                        type="text" 
                        value={ollamaHost}
                        onChange={(e) => setOllamaHost(e.target.value)}
                        placeholder="http://localhost:11434"
                        className="w-full p-2 border border-[#141414] text-xs font-mono bg-transparent"
                      />
                    </div>

                    <div>
                      <label className="text-[10px] font-mono uppercase opacity-50 block mb-1">
                        Model Name 1 {isFetchingModels && <Loader2 size={10} className="inline animate-spin ml-1" />}
                      </label>
                      <div className="flex gap-2">
                        {availableOllamaModels.length > 0 ? (
                          <select 
                            className="w-full p-2 border border-[#141414] text-xs font-mono bg-white"
                            onChange={(e) => setOllamaModel1Name(e.target.value)}
                            value={availableOllamaModels.includes(ollamaModel1Name) ? ollamaModel1Name : ""}
                          >
                            <option value="" disabled>快速選擇模型...</option>
                            {availableOllamaModels.map(name => (
                              <option key={name} value={name}>{name}</option>
                            ))}
                          </select>
                        ) : (
                          <input 
                            type="text" 
                            value={ollamaModel1Name}
                            onChange={(e) => setOllamaModel1Name(e.target.value)}
                            placeholder="例如: llama3.2-vision"
                            className="w-full p-2 border border-[#141414] text-xs font-mono bg-transparent"
                          />
                        )}
                      </div>
                    </div>

                    <div>
                      <label className="text-[10px] font-mono uppercase opacity-50 block mb-1">
                        Model Name 2 {isFetchingModels && <Loader2 size={10} className="inline animate-spin ml-1" />}
                      </label>
                      <div className="flex gap-2">
                        {availableOllamaModels.length > 0 ? (
                          <select 
                            className="w-full p-2 border border-[#141414] text-xs font-mono bg-white"
                            onChange={(e) => setOllamaModel2Name(e.target.value)}
                            value={availableOllamaModels.includes(ollamaModel2Name) ? ollamaModel2Name : ""}
                          >
                            <option value="" disabled>快速選擇模型...</option>
                            {availableOllamaModels.map(name => (
                              <option key={name} value={name}>{name}</option>
                            ))}
                          </select>
                        ) : (
                          <input 
                            type="text" 
                            value={ollamaModel2Name}
                            onChange={(e) => setOllamaModel2Name(e.target.value)}
                            placeholder="例如: llava"
                            className="w-full p-2 border border-[#141414] text-xs font-mono bg-transparent"
                          />
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <input 
                        type="checkbox" 
                        id="stitch-toggle"
                        checked={useOllamaStitching}
                        onChange={(e) => setUseOllamaStitching(e.target.checked)}
                        className="w-4 h-4 border border-[#141414]"
                      />
                      <label htmlFor="stitch-toggle" className="text-[10px] font-mono uppercase font-bold">
                        啟用圖片合併分析 (解決部分模型不支援多張圖片的問題)
                      </label>
                    </div>

                    <div className="flex items-center gap-2 pt-2 border-t border-[#141414]/10">
                      <input 
                        type="checkbox" 
                        id="fast-mode-toggle"
                        checked={isFastMode}
                        onChange={(e) => setIsFastMode(e.target.checked)}
                        className="w-4 h-4 border border-[#141414]"
                      />
                      <label htmlFor="fast-mode-toggle" className="text-[10px] font-mono uppercase font-bold text-green-600">
                        ⚡ 筆電效能模式 (降低解析度與並行數)
                      </label>
                    </div>

                    <div className="p-3 bg-blue-50 border border-blue-200 text-blue-800 text-[10px]">
                      <p className="font-bold mb-1">要在 Ollama 使用本地的 .gguf 檔？</p>
                      <p className="opacity-80 leading-relaxed">
                        網頁瀏覽器無法直接將動輒數 GB 的模型檔傳送給 Ollama。<br/>
                        請在您的電腦終端機執行以下步驟：<br/>
                        1. 建立一個名為 <code>Modelfile</code> 的文字檔。<br/>
                        2. 在檔案中寫入：<code>FROM ./你的模型路徑.gguf</code><br/>
                        3. 執行指令：<code>ollama create 自訂名稱 -f Modelfile</code><br/>
                        4. 然後在上方「Model Name」填入您的「自訂名稱」。
                      </p>
                    </div>

                  </div>
                )}
              </div>
            </div>
          )}

          <div className="border border-[#141414] p-6 bg-white shadow-[4px_4px_0px_0px_rgba(20,20,20,1)]">
            <h2 className="text-xs font-serif italic uppercase opacity-50 mb-4 tracking-widest">Upload Sources</h2>
            
            <div className="space-y-4">
              {/* Folder B Dropzone */}
              <div 
                {...getRootB()} 
                className={cn(
                  "border-2 border-dashed border-[#141414]/20 p-8 text-center cursor-pointer transition-all hover:border-[#141414] group",
                  isDragB && "bg-[#141414]/5 border-[#141414]"
                )}
              >
                <input {...getInputB()} />
                <Upload className="mx-auto mb-2 opacity-30 group-hover:opacity-100 transition-opacity" size={24} />
                <p className="text-xs font-mono uppercase">Upload Folder B (Primary)</p>
                <p className="text-[10px] opacity-40 mt-1">待檢核資料夾 B</p>
              </div>

              {/* Folder C Dropzone */}
              <div 
                {...getRootC()} 
                className={cn(
                  "border-2 border-dashed border-[#141414]/20 p-8 text-center cursor-pointer transition-all hover:border-[#141414] group",
                  isDragC && "bg-[#141414]/5 border-[#141414]"
                )}
              >
                <input {...getInputC()} />
                <Upload className="mx-auto mb-2 opacity-30 group-hover:opacity-100 transition-opacity" size={24} />
                <p className="text-xs font-mono uppercase">Upload Folder C (Alternative)</p>
                <p className="text-[10px] opacity-40 mt-1">備選資料夾 C (供替換)</p>
              </div>
            </div>

            <div className="mt-6 pt-6 border-t border-[#141414]/10">
              <h3 className="text-[11px] font-mono uppercase opacity-50 mb-2">Workflow</h3>
              <ul className="text-[10px] space-y-1 opacity-70">
                <li>1. 檢核 B 資料夾照片</li>
                <li>2. 若不清楚，從 C 資料夾選取較清楚的替換</li>
                <li>3. 雙模型驗證 ({model1.type === 'ollama' ? 'Ollama' : 'Flash'} + {model2.type === 'ollama' ? 'Ollama' : 'Pro'})</li>
                <li>4. 若結果不一致，觸發人工驗證警示</li>
              </ul>
            </div>
          </div>
        </div>

        {/* Comparison List */}
        <div className="lg:col-span-8 space-y-6">
          <div className="border border-[#141414] bg-white shadow-[4px_4px_0px_0px_rgba(20,20,20,1)] overflow-hidden">
            {/* Table Header */}
            <div className="grid grid-cols-[1fr_1fr_1.5fr_40px] border-bottom border-[#141414] bg-[#141414] text-[#E4E3E0] p-3 text-[10px] font-mono uppercase tracking-widest">
              <span>Folder B (Primary)</span>
              <span>Folder C (Alternative)</span>
              <span>AI Analysis</span>
              <span></span>
            </div>

            <div className="divide-y divide-[#141414]">
              {pairs.length === 0 ? (
                <div className="p-20 text-center opacity-30">
                  <ImageIcon size={48} className="mx-auto mb-4" />
                  <p className="text-xs font-mono uppercase">No images uploaded yet</p>
                </div>
              ) : (
                <>
                  {pairs.map((pair) => (
                    <div key={pair.id} className="flex flex-col group hover:bg-[#141414]/5 transition-colors">
                      {/* Serial Info Bar */}
                      <div className="px-4 py-2 bg-[#141414]/5 border-b border-[#141414]/10 flex justify-between items-center">
                        <div className="flex items-center gap-4">
                          <span className="text-[10px] font-mono font-bold uppercase tracking-wider">流水帳: {pair.serial}</span>
                          <div className="h-3 w-[1px] bg-[#141414]/20"></div>
                          <span className="text-[10px] font-mono opacity-50 uppercase">Guard: {pair.imageB?.guardId || pair.imageC?.guardId}</span>
                        </div>
                        
                        {pair.hasConflict && (
                          <div className="flex items-center gap-2 px-2 py-0.5 bg-red-600 text-white rounded animate-pulse">
                            <AlertTriangle size={10} />
                            <span className="text-[9px] font-mono uppercase font-bold">
                              {pair.isLowConfidence && !pair.hasConflict ? "Low Confidence" : "Manual Verification"}
                            </span>
                          </div>
                        )}
                      </div>
                      
                      <div className="grid grid-cols-[1fr_1fr_1.5fr_40px] min-h-[160px]">
                        {/* Image B */}
                        <div className="p-4 border-r border-[#141414]/10 relative">
                          {pair.imageB ? (
                            <div className="space-y-2">
                              <div className="relative aspect-video bg-gray-100 border border-[#141414]/10 overflow-hidden">
                                <img src={pair.imageB.preview} alt="B" className="w-full h-full object-cover" />
                                {pair.result?.winner === 'B' && !pair.hasConflict && (
                                  <div className="absolute top-2 right-2 bg-green-500 text-white p-1 rounded-full shadow-lg">
                                    <Check size={12} />
                                  </div>
                                )}
                              </div>
                              <p className="text-[9px] font-mono opacity-40 truncate" title={pair.imageB.file.name}>{pair.imageB.file.name}</p>
                            </div>
                          ) : (
                            <div className="aspect-video bg-gray-50 border border-dashed border-[#141414]/10 flex items-center justify-center text-[10px] font-mono opacity-30 uppercase">
                              Missing B
                            </div>
                          )}
                        </div>

                        {/* Image C */}
                        <div className="p-4 border-r border-[#141414]/10 relative">
                          {pair.imageC ? (
                            <div className="space-y-2">
                              <div className="relative aspect-video bg-gray-100 border border-[#141414]/10 overflow-hidden">
                                <img src={pair.imageC.preview} alt="C" className="w-full h-full object-cover" />
                                {pair.result?.winner === 'C' && !pair.hasConflict && (
                                  <div className="absolute top-2 right-2 bg-green-500 text-white p-1 rounded-full shadow-lg">
                                    <Check size={12} />
                                  </div>
                                )}
                              </div>
                              <p className="text-[9px] font-mono opacity-40 truncate" title={pair.imageC.file.name}>{pair.imageC.file.name}</p>
                            </div>
                          ) : (
                            <div className="aspect-video bg-gray-50 border border-dashed border-[#141414]/10 flex items-center justify-center text-[10px] font-mono opacity-30 uppercase">
                              Missing C
                            </div>
                          )}
                        </div>

                        {/* Analysis Result */}
                        <div className="p-4 flex flex-col justify-center border-r border-[#141414]/10">
                          {pair.loading ? (
                            <div className="flex items-center gap-2 text-xs font-mono animate-pulse">
                              <Loader2 className="animate-spin" size={14} />
                              Analyzing...
                            </div>
                          ) : pair.result ? (
                            <div className="space-y-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={cn(
                                  "px-2 py-0.5 text-[10px] font-mono uppercase rounded",
                                  pair.hasConflict ? "bg-red-100 text-red-800 border border-red-200" :
                                  pair.result.winner === 'B' ? "bg-green-100 text-green-800" : 
                                  pair.result.winner === 'C' ? "bg-orange-100 text-orange-800" : 
                                  "bg-gray-100 text-gray-800"
                                )}>
                                  {pair.hasConflict ? (pair.result.winner !== pair.result2?.winner ? 'Model Conflict (判斷歧義)' : 'Low Confidence (信心不足)') : 
                                   pair.result.winner === 'B' ? 'Keep B (保留)' : 
                                   pair.result.winner === 'C' ? 'Replace with C (替換)' : 'No Action'}
                                </span>
                              </div>
                              {pair.hasConflict && pair.result2 ? (
                                <div className="space-y-3">
                                  <p className="text-[11px] leading-relaxed font-serif italic text-red-700 font-bold flex items-center gap-1">
                                    <AlertTriangle size={14} />
                                    {pair.result.winner !== pair.result2?.winner ? '雙模型判斷不一致 (加權仲裁中)' : '平均信心度低於門檻 (0.7)'}
                                    {pair.suggestedWinner !== 'Ambiguous' && pair.suggestedWinner !== 'None' && (
                                      <span className="ml-2 bg-blue-600 text-white px-2 py-0.5 rounded-full text-[9px] animate-pulse">
                                        AI 權重建議: {pair.suggestedWinner}
                                      </span>
                                    )}
                                  </p>
                                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    <div className={cn(
                                      "p-3 border-l-2 text-[10px] flex flex-col transition-all",
                                      pair.suggestedWinner === pair.result.winner ? "bg-blue-50/50 border-blue-500 shadow-sm ring-1 ring-blue-200" : "bg-gray-50 border-gray-300 opacity-60"
                                    )}>
                                      <div className="flex justify-between items-center mb-2">
                                        <div className="flex items-center gap-2">
                                          <span className="font-bold uppercase text-[9px] opacity-60">Model 1: {model1.type === 'ollama' ? 'Ollama' : 'Flash'} (Conf: {pair.result.confidence})</span>
                                          {pair.suggestedWinner === pair.result.winner && (
                                            <span className="bg-blue-600 text-white text-[8px] px-1 rounded font-bold">BEST BET</span>
                                          )}
                                        </div>
                                        <span className={cn(
                                          "px-1.5 py-0.5 rounded text-[8px] font-bold uppercase",
                                          pair.result.winner === 'B' ? "bg-green-100 text-green-700" : pair.result.winner === 'C' ? "bg-orange-100 text-orange-700" : "bg-gray-100 text-gray-700"
                                        )}>Winner: {pair.result.winner}</span>
                                      </div>
                                      <p className="opacity-80 italic leading-snug flex-grow">{pair.result.reason}</p>
                                    </div>
                                    <div className={cn(
                                      "p-3 border-l-2 text-[10px] flex flex-col transition-all",
                                      pair.suggestedWinner === pair.result2?.winner ? "bg-blue-50/50 border-blue-500 shadow-sm ring-1 ring-blue-200" : "bg-red-50/50 border-red-300 opacity-60"
                                    )}>
                                      <div className="flex justify-between items-center mb-2">
                                        <div className="flex items-center gap-2">
                                          <span className="font-bold uppercase text-[9px] text-red-600">Model 2: {model2.type === 'ollama' ? 'Ollama' : 'Pro'} (Conf: {pair.result2?.confidence})</span>
                                          {pair.suggestedWinner === pair.result2?.winner && (
                                            <span className="bg-blue-600 text-white text-[8px] px-1 rounded font-bold">BEST BET</span>
                                          )}
                                        </div>
                                        <span className={cn(
                                          "px-1.5 py-0.5 rounded text-[8px] font-bold uppercase",
                                          pair.result2?.winner === 'B' ? "bg-green-100 text-green-700" : pair.result2?.winner === 'C' ? "bg-orange-100 text-orange-700" : "bg-gray-100 text-gray-700"
                                        )}>Winner: {pair.result2?.winner}</span>
                                      </div>
                                      <p className="opacity-80 italic leading-snug flex-grow">{pair.result2?.reason}</p>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <div className="space-y-2">
                                  <p className="text-[11px] leading-relaxed font-serif italic">
                                    {pair.result.reason}
                                  </p>
                                  <p className="text-[9px] font-mono opacity-30 uppercase">
                                    Verified by duality check
                                  </p>
                                </div>
                              )}
                            </div>
                          ) : pair.error ? (
                            <div className="flex items-center gap-2 text-red-500 text-[10px] font-mono">
                              <AlertCircle size={14} />
                              {pair.error}
                            </div>
                          ) : (
                            <div className="text-[10px] font-mono opacity-30 uppercase italic">
                              Waiting for global analysis...
                            </div>
                          )}
                        </div>

                        {/* Actions */}
                        <div className="flex items-center justify-center">
                          <button 
                            onClick={() => removePair(pair.id)}
                            className="text-[#141414]/20 hover:text-red-500 transition-colors"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                  
                  {/* Global Action Bar */}
                  <div className="p-6 bg-[#141414]/5 flex justify-center items-center gap-6">
                    <button 
                      onClick={analyzeAll}
                      disabled={isAnalyzingAll || pairs.filter(p => p.imageB && p.imageC).length === 0}
                      className="px-12 py-4 bg-[#141414] text-[#E4E3E0] font-mono uppercase text-sm tracking-widest hover:bg-[#141414]/90 transition-all disabled:opacity-30 flex items-center gap-3 shadow-[8px_8px_0px_0px_rgba(20,20,20,0.2)] active:translate-x-1 active:translate-y-1 active:shadow-none"
                    >
                      {isAnalyzingAll ? (
                        <>
                          <Loader2 className="animate-spin" size={20} />
                          Processing All Pairs...
                        </>
                      ) : (
                        <>
                          <RefreshCw size={20} />
                          Run Full Analysis
                        </>
                      )}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Summary Dashboard at the bottom */}
          {stats.analyzed > 0 && (
            <div className="border border-[#141414] p-6 bg-white shadow-[4px_4px_0px_0px_rgba(20,20,20,1)] mt-8">
              <h2 className="text-lg font-mono uppercase font-bold mb-6 flex items-center gap-2">
                <BarChart3 size={20} /> Analysis Results Summary
              </h2>
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={chartData}
                        cx="50%"
                        cy="50%"
                        innerRadius={60}
                        outerRadius={90}
                        paddingAngle={5}
                        dataKey="value"
                      >
                        {chartData.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip 
                        contentStyle={{ backgroundColor: '#141414', border: 'none', borderRadius: '0px', color: '#E4E3E0' }}
                        itemStyle={{ color: '#E4E3E0', fontSize: '12px', textTransform: 'uppercase' }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>

                <div className="space-y-4">
                  <div className="p-4 bg-green-50 border border-green-200 flex justify-between items-center">
                    <p className="text-xs font-mono uppercase opacity-70">Selected Folder B (Keep B)</p>
                    <p className="text-3xl font-bold text-green-700">{stats.keepB}</p>
                  </div>
                  <div className="p-4 bg-orange-50 border border-orange-200 flex justify-between items-center">
                    <p className="text-xs font-mono uppercase opacity-70">Selected Folder C (Replace C)</p>
                    <p className="text-3xl font-bold text-orange-700">{stats.replaceWithC}</p>
                  </div>
                  <div className="p-4 bg-red-50 border border-red-200 flex justify-between items-center">
                    <div>
                      <p className="text-xs font-mono uppercase text-red-800 font-bold flex items-center gap-2">
                        <AlertTriangle size={16} />
                        Manual Verification Required
                      </p>
                      <p className="text-[10px] opacity-70 mt-1 text-red-600">判斷歧義或信心度不足</p>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="text-right">
                        <p className="text-3xl font-bold text-red-600">{stats.conflicts}</p>
                        <div className="text-[9px] uppercase font-mono opacity-60 mt-1 flex gap-2 justify-end">
                          <span className="text-blue-600">Suggest B: {stats.suggestedBInConflict}</span>
                          <span className="text-orange-600">Suggest C: {stats.suggestedCInConflict}</span>
                        </div>
                      </div>
                      {stats.conflicts > 0 && (
                        <div className="w-4 h-4 rounded-full bg-red-600 animate-ping"></div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      <LogViewer isOpen={isLogOpen} onClose={() => setIsLogOpen(false)} />

      {/* Footer */}
      <footer className="mt-12 border-t border-[#141414] p-6 text-center">
        <p className="text-[10px] font-mono uppercase opacity-30 tracking-widest">
          &copy; 2026 Vehicle Photo Selector AI • Dual-Model Verification ({model1.type === 'ollama' ? 'Ollama' : 'Flash'} & {model2.type === 'ollama' ? 'Ollama' : 'Pro'})
        </p>
      </footer>
    </div>
  );
}
