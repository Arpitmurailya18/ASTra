import { useState } from 'react';
import Editor from '@monaco-editor/react';

function App() {
  // State for 1-to-1 comparison
  const [code1, setCode1] = useState('// Paste C++ Code 1 here\n');
  const [code2, setCode2] = useState('// Paste C++ Code 2 here\n');
  const [singleResult, setSingleResult] = useState(null);

  // State for Batch processing
  const [batchResults, setBatchResults] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);

  // --- 1-to-1 Comparison Logic ---
  const handleSingleCompare = async () => {
    try {
      const response = await fetch(import.meta.env.VITE_API_URL + '/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_code_1: code1, source_code_2: code2 })
      });
      const data = await response.json();
      setSingleResult(data);
    } catch (error) {
      console.error("API Error:", error);
      alert("Failed to connect to backend!");
    }
  };

  // --- Batch Upload Logic ---
  const handleBatchUpload = async (event) => {
    const files = Array.from(event.target.files);
    if (files.length < 2) {
      alert("Please select at least 2 files for batch comparison.");
      return;
    }

    setIsProcessing(true);
    setBatchResults(null); // Clear previous results

    // 1. Read all files into memory using Promises
    const fileReadPromises = files.map(file => {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => {
          resolve({
            filename: file.name,
            source_code: e.target.result
          });
        };
        reader.readAsText(file);
      });
    });

    // 2. Wait for all files to be read
    const parsedFiles = await Promise.all(fileReadPromises);

    // 3. Send the massive payload to FastAPI
    try {
      const response = await fetch(import.meta.env.VITE_API_URL + '/compare-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: parsedFiles })
      });
      const data = await response.json();
      setBatchResults(data);
    } catch (error) {
      console.error("API Error:", error);
      alert("Batch processing failed!");
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div style={{ padding: '20px', fontFamily: 'sans-serif', backgroundColor: '#1e1e1e', color: '#d4d4d4', minHeight: '100vh' }}>
      <h1 style={{ textAlign: 'center', marginBottom: '20px' }}>AST Anti-Cheat Engine</h1>
      
      {/* 1-to-1 Split Screen */}
      <div style={{ display: 'flex', gap: '20px', height: '40vh' }}>
        <div style={{ flex: 1, border: '1px solid #333', borderRadius: '4px', overflow: 'hidden' }}>
          <Editor height="100%" defaultLanguage="cpp" theme="vs-dark" value={code1} onChange={(val) => setCode1(val)} />
        </div>
        <div style={{ flex: 1, border: '1px solid #333', borderRadius: '4px', overflow: 'hidden' }}>
          <Editor height="100%" defaultLanguage="cpp" theme="vs-dark" value={code2} onChange={(val) => setCode2(val)} />
        </div>
      </div>
      
      <div style={{ textAlign: 'center', margin: '20px 0' }}>
        <button onClick={handleSingleCompare} style={{ padding: '10px 20px', fontSize: '16px', cursor: 'pointer', backgroundColor: '#0e639c', color: 'white', border: 'none', borderRadius: '4px' }}>
          Compare Pair
        </button>
      </div>

      {singleResult && (
        <div style={{ backgroundColor: '#252526', padding: '15px', borderRadius: '8px', border: '1px solid #333', textAlign: 'center', marginBottom: '40px' }}>
          <h3 style={{ color: singleResult.similarity_score > 80 ? '#f14c4c' : '#89d185' }}>Pair Similarity: {singleResult.similarity_score}%</h3>
        </div>
      )}

      {/* --- NEW: Batch Processing Dashboard --- */}
      <hr style={{ borderColor: '#333', margin: '40px 0' }} />
      
      <div style={{ textAlign: 'center' }}>
        <h2>Batch Contest Analysis</h2>
        <p>Upload a folder or select multiple .cpp submissions to find suspicious pairs.</p>
        
        {/* Hidden file input styled as a button */}
        <label style={{ display: 'inline-block', padding: '12px 30px', fontSize: '18px', cursor: 'pointer', backgroundColor: '#d16928', color: 'white', borderRadius: '4px', fontWeight: 'bold' }}>
          Select Contest Submissions (.cpp)
          <input 
            type="file" 
            multiple 
            accept=".cpp" 
            onChange={handleBatchUpload} 
            style={{ display: 'none' }} 
          />
        </label>
        
        {isProcessing && <p style={{ color: '#0e639c', marginTop: '15px' }}>Scanning AST logic for all files... this may take a moment.</p>}
      </div>

      {/* Batch Results Table */}
      {batchResults && (
        <div style={{ backgroundColor: '#252526', padding: '20px', borderRadius: '8px', border: '1px solid #333', marginTop: '20px' }}>
          <h3 style={{ textAlign: 'center', color: '#f14c4c' }}>
            Found {batchResults.suspicious_pairs.length} Suspicious Pairs 
            (out of {batchResults.total_comparisons_made} total checks)
          </h3>
          
          {batchResults.suspicious_pairs.length > 0 ? (
            <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '15px' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #444', textAlign: 'left' }}>
                  <th style={{ padding: '10px' }}>Student 1</th>
                  <th style={{ padding: '10px' }}>Student 2</th>
                  <th style={{ padding: '10px' }}>AST Similarity Score</th>
                </tr>
              </thead>
              <tbody>
                {batchResults.suspicious_pairs.map((pair, index) => (
                  <tr key={index} style={{ borderBottom: '1px solid #333' }}>
                    <td style={{ padding: '10px' }}>{pair.student_1}</td>
                    <td style={{ padding: '10px' }}>{pair.student_2}</td>
                    <td style={{ padding: '10px', color: '#f14c4c', fontWeight: 'bold' }}>{pair.similarity_score}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p style={{ textAlign: 'center', color: '#89d185' }}>No suspicious activity detected in this batch.</p>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
