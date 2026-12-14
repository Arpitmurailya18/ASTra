import { useState, useRef, useEffect } from 'react';
import Editor from '@monaco-editor/react';
import { DEMO_PAIR, DEMO_PAIR_PYTHON, DEMO_CONTEST_FILES } from './demoData';
import RingGraph from './RingGraph';
import './App.css';

const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:8000').replace(/\/+$/, '');
const detectLang = (filename = '') => (/\.py$/i.test(filename) ? 'python' : 'cpp');

function App() {
  // --- Navigation & Guide State ---
  const [activeTab, setActiveTab] = useState('scanner'); // 'scanner' | 'inspector' | 'history'
  const [showGuide, setShowGuide] = useState(true);
  const [serverStatus, setServerStatus] = useState('waking'); // 'waking' | 'ready' | 'offline'

  // --- Side-by-Side Inspector State ---
  const [label1, setLabel1] = useState(DEMO_PAIR.name1);
  const [label2, setLabel2] = useState(DEMO_PAIR.name2);
  const [inspectorLang, setInspectorLang] = useState('cpp');
  const [code1, setCode1] = useState(DEMO_PAIR.code1);
  const [code2, setCode2] = useState(DEMO_PAIR.code2);
  const [singleResult, setSingleResult] = useState(null);
  const [highlights, setHighlights] = useState({ b1: [], b2: [] });
  const [isComparingPair, setIsComparingPair] = useState(false);

  // --- Batch / ZIP Scanner State ---
  const [batchResults, setBatchResults] = useState(null);
  const [unclaimedJobId, setUnclaimedJobId] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [jobProgress, setJobProgress] = useState(0);
  const [jobMessage, setJobMessage] = useState('');
  const [jobError, setJobError] = useState('');
  const [fileCache, setFileCache] = useState({});
  const [threshold, setThreshold] = useState(80);
  const [isDragging, setIsDragging] = useState(false);

  // --- Cluster UI State ---
  const [viewMode, setViewMode] = useState('clusters');
  const [expandedClusters, setExpandedClusters] = useState({});
  const [ringSubView, setRingSubView] = useState({}); // { [clusterId]: 'graph' | 'table' }

  // --- Auth & History State ---
  const [token, setToken] = useState(() => localStorage.getItem('token') || '');
  const [userEmail, setUserEmail] = useState(() => localStorage.getItem('userEmail') || '');
  const [authMode, setAuthMode] = useState('login');
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [userName, setUserName] = useState(() => localStorage.getItem('userName') || '');
  const [nameInput, setNameInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState('');
  const [history, setHistory] = useState([]);

  const editor1Ref = useRef(null);
  const editor2Ref = useRef(null);
  const decorations1Ref = useRef(null);
  const decorations2Ref = useRef(null);
  const pollIntervalRef = useRef(null);
  const langDraftsRef = useRef({
  cpp: { label1: DEMO_PAIR.name1, label2: DEMO_PAIR.name2, code1: DEMO_PAIR.code1, code2: DEMO_PAIR.code2 },
  python: { label1: DEMO_PAIR_PYTHON.name1, label2: DEMO_PAIR_PYTHON.name2, code1: DEMO_PAIR_PYTHON.code1, code2: DEMO_PAIR_PYTHON.code2 },
  });

  // --- Apply Monaco Highlights Safely Across Tab Switches ---
  const syncDecorations = (b1, b2) => {
    if (editor1Ref.current && decorations1Ref.current) {
      decorations1Ref.current.set(
        (b1 || []).map(b => ({
          range: { startLineNumber: b.start, startColumn: 1, endLineNumber: b.end, endColumn: 1 },
          options: {
            isWholeLine: true,
            className: 'moss-highlight',
            overviewRuler: { color: '#f43f5e', position: 1 }
          }
        }))
      );
    }
    if (editor2Ref.current && decorations2Ref.current) {
      decorations2Ref.current.set(
        (b2 || []).map(b => ({
          range: { startLineNumber: b.start, startColumn: 1, endLineNumber: b.end, endColumn: 1 },
          options: {
            isWholeLine: true,
            className: 'moss-highlight',
            overviewRuler: { color: '#f43f5e', position: 1 }
          }
        }))
      );
    }
  };

  useEffect(() => {
    syncDecorations(highlights.b1, highlights.b2);
  }, [highlights, activeTab]);

  const handleEditor1Mount = (editor) => {
    editor1Ref.current = editor;
    decorations1Ref.current = editor.createDecorationsCollection([]);
    syncDecorations(highlights.b1, highlights.b2);
  };

  const handleEditor2Mount = (editor) => {
    editor2Ref.current = editor;
    decorations2Ref.current = editor.createDecorationsCollection([]);
    syncDecorations(highlights.b1, highlights.b2);
  };

  // --- Polling Lifecycle ---
  const stopPolling = () => {
    if (pollIntervalRef.current) {
      clearTimeout(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
  };

  useEffect(() => () => stopPolling(), []);

  // --- Health Wake-Up Check ---
  useEffect(() => {
    let cancelled = false;
    let attempts = 0;

    const pingHealth = async () => {
      try {
        const res = await fetch(`${API_BASE}/status`);
        if (!cancelled && res.ok) {
          setServerStatus('ready');
          return;
        }
      } catch (err) {
        // Cold start in progress
      }
      attempts += 1;
      if (!cancelled) {
        if (attempts < 12) {
          setServerStatus('waking');
          setTimeout(pingHealth, 4000);
        } else {
          setServerStatus('offline');
        }
      }
    };

    pingHealth();
    return () => { cancelled = true; };
  }, []);

  // --- Resume Active Job on Reload ---
  useEffect(() => {
    const checkActiveJob = async () => {
      try {
        const res = await fetch(`${API_BASE}/jobs/active`);
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.job_id && data.status === 'running') {
          setIsProcessing(true);
          setJobProgress(data.progress || 0);
          setJobMessage(data.message || 'Resuming active scan...');
          startPollingJob(data.job_id);
        }
      } catch (err) {
        console.error('Failed to check active job:', err);
      }
    };
    checkActiveJob();
  }, []);

  const claimGuestScan = async (jobId, activeToken) => {
    if (!jobId || !activeToken) return;
    try {
      await fetch(`${API_BASE}/history/claim/${jobId}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${activeToken}` }
      });
      setUnclaimedJobId(null);
    } catch (err) {
      console.error('Failed to save guest scan to history:', err);
    }
  };

  const startPollingJob = (jobId) => {
    stopPolling();
    setJobError('');
    let consecutiveFailures = 0;

    const pollOnce = async () => {
      try {
        const res = await fetch(`${API_BASE}/jobs/${jobId}`);
        if (res.status === 404) {
          stopPolling();
          setIsProcessing(false);
          setJobError('Scan job expired or backend restarted. Please re-run.');
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        consecutiveFailures = 0;
        const data = await res.json();
        setJobProgress(data.progress || 0);
        setJobMessage(data.message || 'Processing...');

        if (data.status === 'completed') {
          stopPolling();
          setIsProcessing(false);
          setBatchResults(data.result);
          setFileCache(data.result.files_content || {});
          setExpandedClusters({ 1: true });
          setViewMode(data.result.clusters && data.result.clusters.length > 0 ? 'clusters' : 'pairs');

          const activeToken = localStorage.getItem('token');
          if (activeToken) {
            if (!data.saved_to_history) {
              await claimGuestScan(jobId, activeToken);
            }
            fetchHistory(activeToken);
          } else {
            setUnclaimedJobId(jobId);
          }
          return;
        }

        if (data.status === 'failed') {
          stopPolling();
          setIsProcessing(false);
          setJobError(data.error || 'Background scan failed.');
          return;
        }

        pollIntervalRef.current = setTimeout(pollOnce, 1200);
      } catch (err) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 5) {
          stopPolling();
          setIsProcessing(false);
          setJobError('Lost connection to backend after 5 retries. The server may have restarted.');
          return;
        }
        setJobMessage(`Backend busy, retrying (${consecutiveFailures}/5)...`);
        pollIntervalRef.current = setTimeout(pollOnce, 1500);
      }
    };

    pollOnce();
  };

  // --- History ---
  const fetchHistory = async (activeToken = token) => {
    if (!activeToken) {
      setHistory([]);
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/history`, {
        headers: { Authorization: `Bearer ${activeToken}` }
      });
      if (res.status === 401) {
        handleLogout();
        return;
      }
      if (res.ok) {
        setHistory(await res.json());
      }
    } catch (err) {
      console.error('Failed to fetch history:', err);
    }
  };

  useEffect(() => {
    fetchHistory(token);
  }, [token]);

  // --- Auth Handlers ---
  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'login' ? '/login' : '/register';
    const payload = authMode === 'register'
      ? { name: nameInput, email: emailInput, password: passwordInput }
      : { email: emailInput, password: passwordInput };

    try {
      const res = await fetch(`${API_BASE}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (!res.ok) {
        setAuthError(data.detail || 'Authentication failed.');
        return;
      }

      localStorage.setItem('token', data.access_token);
      localStorage.setItem('userEmail', data.email);
      localStorage.setItem('userName', data.name || '');

      if (unclaimedJobId) {
        await claimGuestScan(unclaimedJobId, data.access_token);
      }

      setToken(data.access_token);
      setUserEmail(data.email);
      setUserName(data.name || '');
      setShowAuthModal(false);
      setNameInput('');
      setEmailInput('');
      setPasswordInput('');
      setShowPassword(false);
    } catch (err) {
      setAuthError('Could not connect to backend.');
    }
  };

  const handleLogout = () => {
    stopPolling();
    localStorage.removeItem('token');
    localStorage.removeItem('userEmail');
    localStorage.removeItem('userName');
    setToken('');
    setUserEmail('');
    setUserName('');
    setHistory([]);

    // Wipe active scan results and cached student source code
    setBatchResults(null);
    setFileCache({});
    setExpandedClusters({});
    setUnclaimedJobId(null);
    setJobError('');
    setJobProgress(0);
    setJobMessage('');
    setIsProcessing(false);

    // Reset Side-by-Side Inspector and both language buffers
    langDraftsRef.current = {
      cpp: { label1: DEMO_PAIR.name1, label2: DEMO_PAIR.name2, code1: DEMO_PAIR.code1, code2: DEMO_PAIR.code2 },
      python: { label1: DEMO_PAIR_PYTHON.name1, label2: DEMO_PAIR_PYTHON.name2, code1: DEMO_PAIR_PYTHON.code1, code2: DEMO_PAIR_PYTHON.code2 },
    };
    setLabel1(DEMO_PAIR.name1);
    setLabel2(DEMO_PAIR.name2);
    setInspectorLang('cpp');
    setCode1(DEMO_PAIR.code1);
    setCode2(DEMO_PAIR.code2);
    setSingleResult(null);
    setHighlights({ b1: [], b2: [] });

    if (activeTab === 'history') setActiveTab('scanner');
  };

  const handleLoadHistoryScan = async (scanId, savedThreshold) => {
    if (isProcessing) return;
    try {
      const res = await fetch(`${API_BASE}/history/${scanId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) {
        setJobError('Failed to load saved scan.');
        return;
      }
      const data = await res.json();
      setThreshold(savedThreshold);
      setFileCache(data.files_content || {});
      setBatchResults(data);
      setUnclaimedJobId(null);
      setExpandedClusters({ 1: true });
      setViewMode(data.clusters && data.clusters.length > 0 ? 'clusters' : 'pairs');
      setHighlights({ b1: [], b2: [] });
      setActiveTab('scanner');
    } catch (err) {
      setJobError('Error loading scan from history.');
    }
  };

  const handleDeleteHistoryScan = async (scanId) => {
    if (isProcessing) return;
    try {
      const res = await fetch(`${API_BASE}/history/${scanId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        setHistory(prev => prev.filter(item => item.id !== scanId));
      }
    } catch (err) {
      setJobError('Failed to delete scan.');
    }
  };

  const handleSwitchInspectorLang = (targetLang) => {
    if (targetLang === inspectorLang) return;
    // Save current workspace before switching so scanned files aren't lost
    langDraftsRef.current[inspectorLang] = { label1, label2, code1, code2 };

    const next = langDraftsRef.current[targetLang];
    setInspectorLang(targetLang);
    setLabel1(next.label1);
    setLabel2(next.label2);
    setCode1(next.code1);
    setCode2(next.code2);
    setSingleResult(null);
    setHighlights({ b1: [], b2: [] });
  };

  // --- Single Pair Compare & Demo ---
  const runSingleCompare = async (src1 = code1, src2 = code2, lang = inspectorLang) => {
    if (isProcessing) return;
    setIsComparingPair(true);
    try {
      const response = await fetch(`${API_BASE}/compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_code_1: src1, source_code_2: src2, language: lang })
      });
      const data = await response.json();
      setSingleResult(data);
      setHighlights({ b1: data.shared_blocks_1, b2: data.shared_blocks_2 });
    } catch (error) {
      setJobError('Failed to connect to backend for pair comparison.');
    } finally {
      setIsComparingPair(false);
    }
  };

  const handleLoadDemoPair = () => {
    const demo = inspectorLang === 'python' ? DEMO_PAIR_PYTHON : DEMO_PAIR;
    setLabel1(demo.name1);
    setLabel2(demo.name2);
    setCode1(demo.code1);
    setCode2(demo.code2);
    langDraftsRef.current[inspectorLang] = {
      label1: demo.name1, label2: demo.name2, code1: demo.code1, code2: demo.code2
    };
    setActiveTab('inspector');
    runSingleCompare(demo.code1, demo.code2, inspectorLang);
  };

  // --- Batch, ZIP & Demo Contest Submissions ---
  const submitBatchPayload = async (parsedFiles, customThreshold = threshold, label = 'Starting scan...') => {
    if (isProcessing) return;
    setIsProcessing(true);
    setJobError('');
    setJobProgress(0);
    setJobMessage(label);
    setBatchResults(null);
    setUnclaimedJobId(null);
    setHighlights({ b1: [], b2: [] });

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;

      const response = await fetch(`${API_BASE}/compare-batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ files: parsedFiles, threshold: Number(customThreshold) })
      });

      const data = await response.json();
      if (!response.ok) {
        setJobError(data.detail || 'Batch processing failed.');
        setIsProcessing(false);
        return;
      }
      startPollingJob(data.job_id);
    } catch (error) {
      setJobError('Batch processing failed. Check if the backend is awake.');
      setIsProcessing(false);
    }
  };

  const handleRunDemoContest = () => {
    setThreshold(75);
    setActiveTab('scanner');
    submitBatchPayload(DEMO_CONTEST_FILES, 75, 'Running 8-file sample C++ & Python contest...');
  };

  const processBatchFiles = async (fileList) => {
    const files = Array.from(fileList).filter(f => /\.(cpp|cc|cxx|py)$/i.test(f.name));
    if (files.length < 2) {
      setJobError('Please select at least 2 C++ (.cpp) or Python (.py) files.');
      return;
    }
    const parsedFiles = await Promise.all(
      files.map(file => new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve({ filename: file.name, source_code: e.target.result });
        reader.readAsText(file);
      }))
    );
    submitBatchPayload(parsedFiles, threshold, `Uploading ${parsedFiles.length} source files...`);
  };

  const processZipFile = async (file) => {
    if (isProcessing || !file) return;
    setIsProcessing(true);
    setJobError('');
    setJobProgress(0);
    setJobMessage(`Uploading ${file.name}...`);
    setBatchResults(null);
    setUnclaimedJobId(null);
    setHighlights({ b1: [], b2: [] });

    const formData = new FormData();
    formData.append('file', file);
    formData.append('threshold', threshold);

    try {
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;

      const response = await fetch(`${API_BASE}/compare-zip`, {
        method: 'POST',
        headers,
        body: formData
      });
      const data = await response.json();
      if (!response.ok) {
        setJobError(data.detail || 'ZIP processing failed.');
        setIsProcessing(false);
        return;
      }
      startPollingJob(data.job_id);
    } catch (error) {
      setJobError('Failed to upload ZIP to backend.');
      setIsProcessing(false);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (isProcessing) return;

    const dropped = Array.from(e.dataTransfer.files || []);
    if (dropped.length === 1 && dropped[0].name.toLowerCase().endsWith('.zip')) {
      processZipFile(dropped[0]);
    } else if (dropped.length >= 2) {
      processBatchFiles(dropped);
    } else {
      setJobError('Drop either 1 contest .zip archive or at least 2 .cpp / .py files.');
    }
  };

  // --- Load Flagged Pair into Side-by-Side Inspector ---
  const loadPairIntoEditors = async (pair) => {
    const pairLang = detectLang(pair.student_1);
    const missingComment = pairLang === 'python' ? '# Code not found' : '// Code not found';
    const src1 = fileCache[pair.student_1] || missingComment;
    const src2 = fileCache[pair.student_2] || missingComment;

    setLabel1(pair.student_1);
    setLabel2(pair.student_2);
    setInspectorLang(pairLang);
    setCode1(src1);
    setCode2(src2);
    setSingleResult({ similarity_score: pair.similarity_score });
    setHighlights({ b1: [], b2: [] });
    setActiveTab('inspector');
    window.scrollTo({ top: 0, behavior: 'smooth' });

    if (pair.shared_blocks_1 && pair.shared_blocks_2) {
      setHighlights({ b1: pair.shared_blocks_1, b2: pair.shared_blocks_2 });
      return;
    }
    if (!fileCache[pair.student_1] || !fileCache[pair.student_2]) return;

    try {
      const response = await fetch(`${API_BASE}/compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_code_1: src1, source_code_2: src2, language: pairLang })
      });
      if (response.ok) {
        const data = await response.json();
        setHighlights({ b1: data.shared_blocks_1, b2: data.shared_blocks_2 });
      }
    } catch (err) {
      console.error('Failed to fetch on-demand highlights:', err);
    }
  };

  const toggleCluster = (clusterId) => {
    setExpandedClusters(prev => ({ ...prev, [clusterId]: !prev[clusterId] }));
  };

  const downloadCSV = () => {
    if (!batchResults || batchResults.suspicious_pairs.length === 0) return;
    const studentToCluster = {};
    (batchResults.clusters || []).forEach(c => {
      c.members.forEach(m => { studentToCluster[m] = c.cluster_id; });
    });

    let csvContent = 'Cluster ID,Student 1,Student 2,Similarity Score (%)\n';
    batchResults.suspicious_pairs.forEach(pair => {
      const cid = studentToCluster[pair.student_1] || '-';
      csvContent += `${cid},${pair.student_1},${pair.student_2},${pair.similarity_score}\n`;
    });

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'astra_plagiarism_report.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const hasClusters = batchResults?.clusters && batchResults.clusters.length > 0;
  const prunedPct = batchResults && batchResults.total_comparisons_made > 0 && batchResults.candidates_verified !== undefined
    ? (((batchResults.total_comparisons_made - batchResults.candidates_verified) / batchResults.total_comparisons_made) * 100).toFixed(2)
    : null;

  return (
    <div className="app-shell">
      {/* Top Navbar */}
      <header className="navbar">
        <div className="brand-group">
          <div className="brand-logo">
            <div className="brand-icon">
              <img src="/astra-logo.svg" alt="ASTra Logo" />
            </div>
            <div>
              <h1 className="brand-title">ASTra</h1>
              <span className="brand-subtitle">C++ &amp; Python AST Anti-Cheat Engine</span>
            </div>
          </div>

          <span className={`status-pill ${serverStatus}`}>
            {serverStatus === 'ready' && '● Engine Online'}
            {serverStatus === 'waking' && '⏳ Waking Server...'}
            {serverStatus === 'offline' && '● Engine Offline'}
          </span>
        </div>

        <div className="nav-actions">
          <button
            className="btn btn-ghost"
            onClick={() => setShowGuide(prev => !prev)}>
            {showGuide ? 'Hide Guide' : 'How to Use'}
          </button>

          {token ? (
            <>
              <span style={{ fontSize: '13px', color: '#94a3b8' }} title={userEmail}>
                {userName || userEmail}
              </span>
              <button className="btn btn-secondary" onClick={handleLogout} disabled={isProcessing}>
                Logout
              </button>
            </>
          ) : (
            <>
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setAuthMode('login');
                  setAuthError('');
                  setShowPassword(false);
                  setShowAuthModal(true);
                }}>
                Login
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  setAuthMode('register');
                  setAuthError('');
                  setShowPassword(false);
                  setShowAuthModal(true);
                }}>
                Register
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main Workspace */}
      <main className="main-container">
        {/* Collapsible Quick-Start Guide */}
        {showGuide && (
          <section className="guide-card">
            <div className="guide-header">
              <h2>How ASTra Detects C++ &amp; Python Plagiarism</h2>
              <button className="btn btn-ghost" style={{ padding: '4px 10px', fontSize: '12px' }} onClick={() => setShowGuide(false)}>
                Dismiss ✕
              </button>
            </div>
            <div className="guide-grid">
              <div className="guide-step">
                <span className="guide-step-num">Step 1 · Upload or Demo</span>
                <h4>Drop a Contest .ZIP or Try a Sample</h4>
                <p>Upload up to 3,000 C++ / Python files in a <code>.zip</code>, or click <strong>Run 6-File Demo</strong> to test instantly without any files.</p>
              </div>
              <div className="guide-step">
                <span className="guide-step-num">Step 2 · Structural AST Analysis</span>
                <h4>Ignores Renames &amp; Templates</h4>
                <p>Tree-sitter normalizes variable names, loops (<code>for</code>/<code>while</code>), and types (<code>int</code>/<code>ll</code>), and auto-strips common CP boilerplate.</p>
              </div>
              <div className="guide-step">
                <span className="guide-step-num">Step 3 · Inspect Rings</span>
                <h4>Audit Plagiarism Rings &amp; Highlights</h4>
                <p>Connected matches group into DSU Rings with edge density scores. Click <strong>View Code</strong> on any link to see red AST highlights side-by-side.</p>
              </div>
            </div>
          </section>
        )}

        {/* Workspace Navigation Tabs */}
        <nav className="tabs-bar">
          <button
            className={`tab-btn ${activeTab === 'scanner' ? 'active' : ''}`}
            onClick={() => setActiveTab('scanner')}>
            Contest Scanner
            {batchResults && <span className="tab-count">{batchResults.suspicious_pairs.length} flagged</span>}
          </button>

          <button
            className={`tab-btn ${activeTab === 'inspector' ? 'active' : ''}`}
            onClick={() => setActiveTab('inspector')}>
            Side-by-Side Inspector
          </button>

          <button
            className={`tab-btn ${activeTab === 'history' ? 'active' : ''}`}
            onClick={() => setActiveTab('history')}>
            Saved History
            {token && <span className="tab-count">{history.length}</span>}
          </button>
        </nav>

        {/* ================= TAB 1: CONTEST SCANNER ================= */}
        {activeTab === 'scanner' && (
          <div>
            <div className="scanner-grid">
              {/* Drag & Drop Upload Zone */}
              <div
                className={`dropzone ${isDragging ? 'dragging' : ''}`}
                onDragOver={(e) => { e.preventDefault(); if (!isProcessing) setIsDragging(true); }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}>
                <div className="dropzone-icon">📦</div>
                <h3>Drop Contest Archive (.zip) or C++ / Python Files</h3>
                <p>
                  Supports up to 3,000 <code>.cpp</code> &amp; <code>.py</code> submissions per scan with automatic inverted-index pruning and boilerplate filtering.
                </p>

                <div className="upload-actions">
                  <label className="btn btn-primary" style={{ opacity: isProcessing ? 0.5 : 1, pointerEvents: isProcessing ? 'none' : 'auto' }}>
                    Upload .ZIP Archive
                    <input
                      type="file"
                      accept=".zip"
                      disabled={isProcessing}
                      onChange={(e) => { processZipFile(e.target.files[0]); e.target.value = null; }}
                      style={{ display: 'none' }}
                    />
                  </label>

                  <label className="btn btn-secondary" style={{ opacity: isProcessing ? 0.5 : 1, pointerEvents: isProcessing ? 'none' : 'auto' }}>
                    Select .CPP / .PY Files
                    <input
                      type="file"
                      multiple
                      accept=".cpp,.cc,.cxx,.py"
                      disabled={isProcessing}
                      onChange={(e) => { processBatchFiles(e.target.files); e.target.value = null; }}
                      style={{ display: 'none' }}
                    />
                  </label>
                </div>
              </div>

              {/* Threshold & One-Click Demo Controls */}
              <div className="controls-panel">
                <div>
                  <div className="slider-header">
                    <span style={{ fontWeight: 600, fontSize: '14px' }}>Similarity Threshold</span>
                    <span className="threshold-value">{threshold}%</span>
                  </div>
                  <input
                    type="range"
                    min="50"
                    max="100"
                    disabled={isProcessing}
                    value={threshold}
                    onChange={(e) => setThreshold(Number(e.target.value))}
                    className="range-input"
                  />
                  <div className="slider-labels">
                    <span>50% (Strict)</span>
                    <span>80% (Recommended)</span>
                    <span>100% (Exact)</span>
                  </div>
                </div>

                <div className="demo-box">
                  <p>
                    <strong>First time here?</strong> Run a pre-built <strong>8-file mixed contest</strong> (6 C++ &amp; 2 Python): a 3-student C++ ring, a 2-student C++ copy, a 2-student obfuscated Python pair, and 1 original C++ file.
                  </p>
                  <button
                    className="btn btn-demo"
                    style={{ width: '100%' }}
                    disabled={isProcessing}
                    onClick={handleRunDemoContest}>
                    ⚡ Run 8-File Mixed Demo (C++ &amp; Python)
                  </button>
                </div>
              </div>
            </div>

            {/* Live Progress Bar */}
            {isProcessing && (
              <div className="progress-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13.5px', fontWeight: 600 }}>
                  <span style={{ color: '#38bdf8' }}>{jobMessage}</span>
                  <span>{jobProgress}%</span>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${jobProgress}%` }} />
                </div>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Other scan actions are paused while the background engine runs. Safe to refresh—progress will auto-resume.
                </div>
              </div>
            )}

            {/* Inline Error Banner */}
            {jobError && <div className="error-banner">{jobError}</div>}

            {/* Results Dashboard */}
            {batchResults && (
              <div>
                {/* KPI Summary Row */}
                <div className="kpi-grid">
                  <div className="kpi-card">
                    <div className="kpi-label">Flagged Pairs</div>
                    <div className="kpi-value" style={{ color: batchResults.suspicious_pairs.length > 0 ? '#f43f5e' : '#10b981' }}>
                      {batchResults.suspicious_pairs.length}
                    </div>
                    <div className="kpi-sub">Threshold ≥ {threshold}%</div>
                  </div>

                  <div className="kpi-card">
                    <div className="kpi-label">Plagiarism Rings</div>
                    <div className="kpi-value" style={{ color: '#a5b4fc' }}>
                      {batchResults.clusters ? batchResults.clusters.length : 0}
                    </div>
                    <div className="kpi-sub">
                      {batchResults.bridge_pairs_cut ? `${batchResults.bridge_pairs_cut} weak bridges cut` : 'Density-verified DSU'}
                    </div>
                  </div>

                  <div className="kpi-card">
                    <div className="kpi-label">Search Space Pruned</div>
                    <div className="kpi-value" style={{ color: '#10b981' }}>
                      {prunedPct !== null ? `${prunedPct}%` : '—'}
                    </div>
                    <div className="kpi-sub">
                      {batchResults.candidates_verified?.toLocaleString() ?? batchResults.total_comparisons_made.toLocaleString()} / {batchResults.total_comparisons_made.toLocaleString()} checked
                    </div>
                  </div>

                  <div className="kpi-card">
                    <div className="kpi-label">Boilerplate Stripped</div>
                    <div className="kpi-value" style={{ color: '#38bdf8' }}>
                      {batchResults.boilerplate_subtrees_ignored}
                    </div>
                    <div className="kpi-sub">Shared AST subtrees ignored</div>
                  </div>
                </div>

                {/* Results Table / Rings Container */}
                <div className="card">
                  <div className="results-toolbar">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                      <h3 style={{ margin: 0, fontSize: '16px' }}>Detection Report</h3>
                      {hasClusters && (
                        <div className="segmented-control">
                          <button
                            className={`segmented-btn ${viewMode === 'clusters' ? 'active' : ''}`}
                            onClick={() => setViewMode('clusters')}>
                            🔗 Rings ({batchResults.clusters.length})
                          </button>
                          <button
                            className={`segmented-btn ${viewMode === 'pairs' ? 'active' : ''}`}
                            onClick={() => setViewMode('pairs')}>
                            📋 All Pairs ({batchResults.suspicious_pairs.length})
                          </button>
                        </div>
                      )}
                    </div>

                    {batchResults.suspicious_pairs.length > 0 && (
                      <button className="btn btn-success" onClick={downloadCSV}>
                        ⬇️ Export CSV
                      </button>
                    )}
                  </div>

                  {batchResults.suspicious_pairs.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '32px 12px', color: '#10b981' }}>
                      No suspicious pairs detected above {threshold}%.
                    </div>
                  ) : viewMode === 'clusters' && hasClusters ? (
                    <div className="ring-list">
                      {batchResults.clusters.map((cluster) => {
                        const isOpen = !!expandedClusters[cluster.cluster_id];
                        return (
                          <div key={cluster.cluster_id} className="ring-card">
                            <div className="ring-header" onClick={() => toggleCluster(cluster.cluster_id)}>
                              <div className="ring-meta">
                                <span style={{ fontWeight: 700, color: '#f43f5e' }}>
                                  {isOpen ? '▼' : '▶'} Ring #{cluster.cluster_id}
                                </span>
                                <span className="badge badge-neutral">{cluster.size} students</span>
                                <span className="badge badge-neutral">
                                  {detectLang(cluster.members[0]) === 'python' ? 'Python' : 'C++'}
                                </span>
                                <span style={{ fontSize: '13px', color: '#94a3b8' }}>
                                  Max <strong style={{ color: '#f43f5e' }}>{cluster.max_similarity}%</strong> · Avg <strong>{cluster.avg_similarity}%</strong>
                                  {cluster.density !== undefined && (
                                    <> · Density <strong style={{ color: cluster.is_loose_chain ? '#f59e0b' : '#10b981' }}>{cluster.density}%</strong></>
                                  )}
                                </span>
                                {cluster.is_loose_chain && (
                                  <span className="badge badge-warn">⚠️ Possible Chain</span>
                                )}
                              </div>

                              <div className="member-chips">
                                {cluster.members.map(m => (
                                  <span key={m} className="member-chip">{m}</span>
                                ))}
                              </div>
                            </div>

                            {isOpen && (
                              <div className="ring-body">
                                <div className="ring-view-bar">
                                  <span style={{ fontSize: '12.5px', color: '#94a3b8' }}>
                                    {cluster.pairs.length} flagged {cluster.pairs.length === 1 ? 'link' : 'links'} inside Ring #{cluster.cluster_id}
                                  </span>
                                  <div className="segmented-control">
                                    <button
                                      className={`segmented-btn ${(ringSubView[cluster.cluster_id] || (cluster.size >= 3 ? 'graph' : 'table')) === 'graph' ? 'active' : ''}`}
                                      onClick={() => setRingSubView(prev => ({ ...prev, [cluster.cluster_id]: 'graph' }))}>
                                      🕸️ Graph
                                    </button>
                                    <button
                                      className={`segmented-btn ${(ringSubView[cluster.cluster_id] || (cluster.size >= 3 ? 'graph' : 'table')) === 'table' ? 'active' : ''}`}
                                      onClick={() => setRingSubView(prev => ({ ...prev, [cluster.cluster_id]: 'table' }))}>
                                      📋 Table
                                    </button>
                                  </div>
                                </div>

                                {(ringSubView[cluster.cluster_id] || (cluster.size >= 3 ? 'graph' : 'table')) === 'graph' ? (
                                  <RingGraph cluster={cluster} onSelectPair={loadPairIntoEditors} />
                                ) : (
                                  <table className="data-table">
                                    <thead>
                                      <tr>
                                        <th>Student 1</th>
                                        <th>Student 2</th>
                                        <th>Similarity</th>
                                        <th>Action</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {cluster.pairs.map((pair, idx) => (
                                        <tr key={idx}>
                                          <td className="mono-file">{pair.student_1}</td>
                                          <td className="mono-file">{pair.student_2}</td>
                                          <td style={{ color: '#f43f5e', fontWeight: 700 }}>{pair.similarity_score}%</td>
                                          <td>
                                            <button className="btn btn-primary" style={{ padding: '5px 11px', fontSize: '12.5px' }} onClick={() => loadPairIntoEditors(pair)}>
                                              🔍 View Code
                                            </button>
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div style={{ overflowX: 'auto' }}>
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Student 1</th>
                            <th>Student 2</th>
                            <th>Weighted Similarity</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {batchResults.suspicious_pairs.map((pair, idx) => (
                            <tr key={idx}>
                              <td className="mono-file">{pair.student_1}</td>
                              <td className="mono-file">{pair.student_2}</td>
                              <td style={{ color: '#f43f5e', fontWeight: 700 }}>{pair.similarity_score}%</td>
                              <td>
                                <button className="btn btn-primary" style={{ padding: '5px 11px', fontSize: '12.5px' }} onClick={() => loadPairIntoEditors(pair)}>
                                  🔍 View Code
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================= TAB 2: SIDE-BY-SIDE INSPECTOR ================= */}
        {activeTab === 'inspector' && (
          <div>
            <div className="inspector-toolbar">
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <button
                  className="btn btn-primary"
                  disabled={isProcessing || isComparingPair}
                  onClick={() => runSingleCompare()}>
                  {isComparingPair ? 'Comparing...' : '⚡ Compare Pair'}
                </button>
                <button
                  className="btn btn-demo"
                  disabled={isProcessing || isComparingPair}
                  onClick={handleLoadDemoPair}>
                  Load Obfuscated Demo Pair
                </button>
                <div className="segmented-control">
                  <button
                    className={`segmented-btn ${inspectorLang === 'cpp' ? 'active' : ''}`}
                    onClick={() => handleSwitchInspectorLang('cpp')}>
                    C++
                  </button>
                  <button
                    className={`segmented-btn ${inspectorLang === 'python' ? 'active' : ''}`}
                    onClick={() => handleSwitchInspectorLang('python')}>
                    Python
                  </button>
                </div>
              </div>

              {singleResult && (
                <div className={`score-pill ${singleResult.similarity_score >= threshold ? 'high' : 'low'}`}>
                  AST Similarity: {singleResult.similarity_score}%
                </div>
              )}
            </div>

            <div className="editors-grid">
              <div className="editor-pane">
                <div className="editor-pane-header">
                  <span>{label1}</span>
                  <span style={{ color: '#64748b', fontSize: '11.5px' }}>
                    {inspectorLang === 'python' ? 'Python' : 'C++'}
                  </span>
                </div>
                <Editor
                  height="56vh"
                  language={inspectorLang}
                  theme="vs-dark"
                  value={code1}
                  onChange={(val) => setCode1(val || '')}
                  onMount={handleEditor1Mount}
                  options={{ minimap: { enabled: false }, fontSize: 13.5, scrollBeyondLastLine: false }}
                />
              </div>

              <div className="editor-pane">
                <div className="editor-pane-header">
                  <span>{label2}</span>
                  <span style={{ color: '#64748b', fontSize: '11.5px' }}>
                    {inspectorLang === 'python' ? 'Python' : 'C++'}
                  </span>
                </div>
                <Editor
                  height="56vh"
                  language={inspectorLang}
                  theme="vs-dark"
                  value={code2}
                  onChange={(val) => setCode2(val || '')}
                  onMount={handleEditor2Mount}
                  options={{ minimap: { enabled: false }, fontSize: 13.5, scrollBeyondLastLine: false }}
                />
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 3: SAVED HISTORY ================= */}
        {activeTab === 'history' && (
          <div className="card">
            {!token ? (
              <div style={{ textAlign: 'center', padding: '36px 16px' }}>
                <h3 style={{ marginTop: 0 }}>Sign in to Save &amp; Reload Past Scans</h3>
                <p style={{ color: '#94a3b8', maxWidth: '420px', margin: '0 auto 18px', fontSize: '14px' }}>
                  Logged-in scans are stored automatically in PostgreSQL so you can restore rings and inspect flagged code later without re-uploading.
                </p>
                <button
                  className="btn btn-primary"
                  onClick={() => { setAuthMode('login'); setAuthError(''); setShowAuthModal(true); setShowPassword(false); }}>
                  Login or Create Account
                </button>
              </div>
            ) : history.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '32px 16px', color: '#94a3b8' }}>
                No saved scans yet. Run a contest scan or try the 6-file demo while logged in to save it here.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Scan Name</th>
                      <th>Threshold</th>
                      <th>Flagged Pairs</th>
                      <th>Date</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((item) => (
                      <tr key={item.id}>
                        <td style={{ fontWeight: 600 }}>{item.scan_name}</td>
                        <td>{item.threshold}%</td>
                        <td style={{ color: item.flagged_count > 0 ? '#f43f5e' : '#10b981', fontWeight: 700 }}>
                          {item.flagged_count}
                        </td>
                        <td style={{ color: '#94a3b8', fontSize: '13px' }}>
                          {new Date(item.created_at).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata',
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: true,
                          })} IST
                        </td>
                        <td style={{ display: 'flex', gap: '8px' }}>
                          <button
                            className="btn btn-primary"
                            style={{ padding: '5px 11px', fontSize: '12.5px' }}
                            disabled={isProcessing}
                            onClick={() => handleLoadHistoryScan(item.id, item.threshold)}>
                            Load
                          </button>
                          <button
                            className="btn btn-danger-soft"
                            style={{ padding: '5px 11px', fontSize: '12.5px' }}
                            disabled={isProcessing}
                            onClick={() => handleDeleteHistoryScan(item.id)}>
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </main>

      <footer className="app-footer">
        <span>
          © {new Date().getFullYear()} <strong>ASTra</strong> · Built by{' '}
          <a href="https://github.com/Arpitmurailya18" target="_blank" rel="noreferrer">
            Arpit Jatav
          </a>
        </span>
        <div className="footer-links">
          <a href="https://github.com/Arpitmurailya18/ASTra" target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a href="https://www.linkedin.com/in/arpit-jatav/" target="_blank" rel="noreferrer">
            LinkedIn
          </a>
        </div>
      </footer>

      {/* Auth Modal */}
      {showAuthModal && (
        <div className="modal-backdrop" onClick={() => setShowAuthModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h2 style={{ margin: '0 0 6px', fontSize: '20px' }}>
              {authMode === 'login' ? 'Welcome back' : 'Create an account'}
            </h2>
            <p style={{ margin: '0 0 18px', fontSize: '13px', color: '#94a3b8' }}>
              {authMode === 'login' ? 'Sign in to access your saved contest scans.' : 'Save scan reports and reload plagiarism rings anytime.'}
            </p>
            <form onSubmit={handleAuthSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {authMode === 'register' && (
                <input
                  className="modal-input"
                  type="text"
                  placeholder="Full Name or Organization"
                  required
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                />
              )}

              <input
                className="modal-input"
                type="email"
                placeholder="Email address"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
              />

              <div className="password-field">
                <input
                  className="modal-input"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Password (min 6 characters)"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword(prev => !prev)}
                >
                  {showPassword ? (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </svg>
                  ) : (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                </button>
              </div>

              {authError && <div className="error-banner" style={{ marginTop: 0 }}>{authError}</div>}
              <button type="submit" className="btn btn-primary" style={{ padding: '10px', marginTop: '4px' }}>
                {authMode === 'login' ? 'Sign In' : 'Sign Up'}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => { setShowAuthModal(false); setShowPassword(false); }}>
                Cancel
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;