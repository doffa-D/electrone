"""
Intelligent Text Chunking and Threaded Word Bounding Box Processing

This module provides advanced text chunking strategies for different content types
and parallel processing capabilities for word bounding box extraction.
"""

import re
import time
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from typing import List, Dict, Any, Optional, Tuple, Callable
from enum import Enum
from logger_setup import get_logger

logger = get_logger(__name__)


class ContentType(Enum):
    """Content type classification for optimal chunking."""
    PROSE = "prose"
    CODE = "code"
    MIXED = "mixed"
    STRUCTURED = "structured"  # Lists, tables, etc.


@dataclass
class TextChunk:
    """Represents a chunk of text with metadata."""
    content: str
    start_index: int
    end_index: int
    content_type: ContentType
    chunk_id: int
    word_count: int = 0
    line_count: int = 0
    
    def __post_init__(self):
        self.word_count = len(self.content.split())
        self.line_count = self.content.count('\n') + 1


@dataclass
class ChunkingConfig:
    """Configuration for text chunking strategies."""
    # Size limits for different content types
    prose_chunk_size: int = 200  # characters
    code_chunk_size: int = 150   # characters  
    mixed_chunk_size: int = 180  # characters
    
    # Minimum chunk sizes to avoid tiny chunks
    min_chunk_size: int = 20
    
    # Maximum chunks to process in parallel
    max_parallel_chunks: int = 4
    
    # Thread pool size
    thread_pool_size: int = 3


class IntelligentTextChunker:
    """Advanced text chunking with content-aware strategies."""
    
    def __init__(self, config: ChunkingConfig = None):
        self.config = config or ChunkingConfig()
        
        # Patterns for content type detection
        self.code_patterns = [
            r'^\s*(def|class|import|from|if|for|while|try|except)\s+',
            r'^\s*[a-zA-Z_][a-zA-Z0-9_]*\s*[=\(]',  # Variable assignment or function call
            r'[{}();]',  # Code punctuation
            r'^\s*//|^\s*/\*|^\s*#',  # Comments
        ]
        
        self.structured_patterns = [
            r'^\s*[-*+]\s+',  # List items
            r'^\s*\d+\.\s+',  # Numbered lists
            r'^\s*\|.*\|',    # Table rows
            r'^\s*>',         # Blockquotes
        ]
    
    def detect_content_type(self, text: str) -> ContentType:
        """Detect the primary content type of text."""
        lines = text.split('\n')
        
        code_score = 0
        structured_score = 0
        total_lines = len(lines)
        
        for line in lines:
            if not line.strip():
                continue
                
            # Check for code patterns
            for pattern in self.code_patterns:
                if re.search(pattern, line, re.MULTILINE):
                    code_score += 1
                    break
            
            # Check for structured patterns
            for pattern in self.structured_patterns:
                if re.search(pattern, line, re.MULTILINE):
                    structured_score += 1
                    break
        
        # Determine content type based on scores
        if code_score > total_lines * 0.3:
            return ContentType.CODE
        elif structured_score > total_lines * 0.2:
            return ContentType.STRUCTURED
        elif code_score > 0 and structured_score > 0:
            return ContentType.MIXED
        else:
            return ContentType.PROSE
    
    def chunk_by_paragraphs(self, text: str, max_size: int) -> List[TextChunk]:
        """Chunk text by paragraphs with size limits."""
        chunks = []
        paragraphs = re.split(r'\n\s*\n', text)
        
        current_chunk = ""
        start_index = 0
        chunk_id = 0
        
        for paragraph in paragraphs:
            paragraph = paragraph.strip()
            if not paragraph:
                continue
            
            # If adding this paragraph would exceed max_size, finalize current chunk
            if current_chunk and len(current_chunk) + len(paragraph) + 2 > max_size:
                if current_chunk.strip():
                    content_type = self.detect_content_type(current_chunk)
                    chunks.append(TextChunk(
                        content=current_chunk.strip(),
                        start_index=start_index,
                        end_index=start_index + len(current_chunk),
                        content_type=content_type,
                        chunk_id=chunk_id
                    ))
                    chunk_id += 1
                
                # Start new chunk
                current_chunk = paragraph
                start_index = text.find(paragraph, start_index)
            else:
                # Add to current chunk
                if current_chunk:
                    current_chunk += "\n\n" + paragraph
                else:
                    current_chunk = paragraph
                    start_index = text.find(paragraph, start_index)
        
        # Add final chunk
        if current_chunk.strip():
            content_type = self.detect_content_type(current_chunk)
            chunks.append(TextChunk(
                content=current_chunk.strip(),
                start_index=start_index,
                end_index=start_index + len(current_chunk),
                content_type=content_type,
                chunk_id=chunk_id
            ))
        
        return chunks
    
    def chunk_by_sentences(self, text: str, max_size: int) -> List[TextChunk]:
        """Chunk text by sentences with size limits."""
        chunks = []
        
        # Simple sentence splitting (can be enhanced with NLTK/spaCy)
        sentences = re.split(r'[.!?]+\s+', text)
        
        current_chunk = ""
        start_index = 0
        chunk_id = 0
        
        for sentence in sentences:
            sentence = sentence.strip()
            if not sentence:
                continue
            
            # If adding this sentence would exceed max_size, finalize current chunk
            if current_chunk and len(current_chunk) + len(sentence) + 2 > max_size:
                if current_chunk.strip():
                    content_type = self.detect_content_type(current_chunk)
                    chunks.append(TextChunk(
                        content=current_chunk.strip(),
                        start_index=start_index,
                        end_index=start_index + len(current_chunk),
                        content_type=content_type,
                        chunk_id=chunk_id
                    ))
                    chunk_id += 1
                
                # Start new chunk
                current_chunk = sentence
                start_index = text.find(sentence, start_index)
            else:
                # Add to current chunk
                if current_chunk:
                    current_chunk += ". " + sentence
                else:
                    current_chunk = sentence
                    start_index = text.find(sentence, start_index)
        
        # Add final chunk
        if current_chunk.strip():
            content_type = self.detect_content_type(current_chunk)
            chunks.append(TextChunk(
                content=current_chunk.strip(),
                start_index=start_index,
                end_index=start_index + len(current_chunk),
                content_type=content_type,
                chunk_id=chunk_id
            ))
        
        return chunks
    
    def chunk_by_code_blocks(self, text: str, max_size: int) -> List[TextChunk]:
        """Chunk code by logical blocks (functions, classes, etc.)."""
        chunks = []
        lines = text.split('\n')
        
        current_chunk = ""
        start_index = 0
        chunk_id = 0
        current_line_start = 0
        
        i = 0
        while i < len(lines):
            line = lines[i]
            
            # Check if this is a function/class definition
            if re.match(r'^\s*(def|class|async def)\s+', line):
                # Finalize current chunk if it exists
                if current_chunk.strip() and len(current_chunk) > self.config.min_chunk_size:
                    chunks.append(TextChunk(
                        content=current_chunk.strip(),
                        start_index=start_index,
                        end_index=start_index + len(current_chunk),
                        content_type=ContentType.CODE,
                        chunk_id=chunk_id
                    ))
                    chunk_id += 1
                
                # Start new chunk with function/class
                current_chunk = line
                start_index = current_line_start
                
                # Find the end of this function/class by indentation
                base_indent = len(line) - len(line.lstrip())
                i += 1
                
                while i < len(lines):
                    next_line = lines[i]
                    if next_line.strip():  # Non-empty line
                        next_indent = len(next_line) - len(next_line.lstrip())
                        if next_indent <= base_indent and not next_line.strip().startswith(('"""', "'''")):
                            # End of function/class
                            break
                    
                    current_chunk += '\n' + next_line
                    
                    # Check size limit
                    if len(current_chunk) > max_size:
                        break
                    
                    i += 1
                
                # Don't increment i again as it's already at the next line
                continue
            else:
                # Regular line - add to current chunk
                if current_chunk:
                    current_chunk += '\n' + line
                else:
                    current_chunk = line
                    start_index = current_line_start
                
                # Check size limit
                if len(current_chunk) > max_size:
                    chunks.append(TextChunk(
                        content=current_chunk.strip(),
                        start_index=start_index,
                        end_index=start_index + len(current_chunk),
                        content_type=ContentType.CODE,
                        chunk_id=chunk_id
                    ))
                    chunk_id += 1
                    current_chunk = ""
            
            current_line_start += len(line) + 1  # +1 for newline
            i += 1
        
        # Add final chunk
        if current_chunk.strip() and len(current_chunk) > self.config.min_chunk_size:
            chunks.append(TextChunk(
                content=current_chunk.strip(),
                start_index=start_index,
                end_index=start_index + len(current_chunk),
                content_type=ContentType.CODE,
                chunk_id=chunk_id
            ))
        
        return chunks
    
    def chunk_text(self, text: str) -> List[TextChunk]:
        """Main chunking method that selects optimal strategy based on content."""
        if not text or len(text) < self.config.min_chunk_size:
            return []
        
        # Detect overall content type
        content_type = self.detect_content_type(text)
        
        # Select chunking strategy and size based on content type
        if content_type == ContentType.CODE:
            max_size = self.config.code_chunk_size
            chunks = self.chunk_by_code_blocks(text, max_size)
        elif content_type == ContentType.PROSE:
            max_size = self.config.prose_chunk_size
            chunks = self.chunk_by_paragraphs(text, max_size)
        elif content_type == ContentType.STRUCTURED:
            max_size = self.config.mixed_chunk_size
            chunks = self.chunk_by_paragraphs(text, max_size)
        else:  # MIXED
            max_size = self.config.mixed_chunk_size
            chunks = self.chunk_by_sentences(text, max_size)
        
        # Filter out chunks that are too small
        chunks = [chunk for chunk in chunks if len(chunk.content) >= self.config.min_chunk_size]
        
        # Limit number of chunks for performance
        if len(chunks) > self.config.max_parallel_chunks:
            logger.debug(f"Limiting chunks from {len(chunks)} to {self.config.max_parallel_chunks} for performance")
            chunks = chunks[:self.config.max_parallel_chunks]
        
        logger.debug(f"Created {len(chunks)} chunks for {content_type.value} content ({len(text)} chars)")
        return chunks


class ThreadedWordBoxProcessor:
    """Threaded processor for word bounding box extraction."""
    
    def __init__(self, config: ChunkingConfig = None):
        self.config = config or ChunkingConfig()
        self.chunker = IntelligentTextChunker(config)
    
    def process_chunk(self, chunk: TextChunk, control, word_extraction_func: Callable) -> Dict[str, Any]:
        """Process a single text chunk to extract word bounding boxes."""
        start_time = time.perf_counter()
        
        try:
            logger.debug(f"Processing chunk {chunk.chunk_id}: {len(chunk.content)} chars, {chunk.word_count} words")
            
            # Create a temporary range for this chunk
            # Note: This is a simplified approach - in practice, you'd need to
            # create a proper text range that corresponds to the chunk's position
            word_boxes = word_extraction_func(control, chunk.content, chunk.start_index)
            
            processing_time = (time.perf_counter() - start_time) * 1000
            
            return {
                'chunk_id': chunk.chunk_id,
                'word_boxes': word_boxes or [],
                'start_index': chunk.start_index,
                'end_index': chunk.end_index,
                'processing_time_ms': processing_time,
                'word_count': chunk.word_count,
                'success': True
            }
            
        except Exception as e:
            processing_time = (time.perf_counter() - start_time) * 1000
            logger.error(f"Error processing chunk {chunk.chunk_id}: {e}")
            
            return {
                'chunk_id': chunk.chunk_id,
                'word_boxes': [],
                'start_index': chunk.start_index,
                'end_index': chunk.end_index,
                'processing_time_ms': processing_time,
                'word_count': chunk.word_count,
                'success': False,
                'error': str(e)
            }
    
    def process_text_parallel(self, text: str, control, word_extraction_func: Callable) -> List[Dict[str, Any]]:
        """Process text in parallel chunks and return combined word boxes."""
        if not text or len(text) < self.config.min_chunk_size:
            logger.debug("Text too small for chunking, processing directly")
            return []
        
        # Create chunks
        chunks = self.chunker.chunk_text(text)
        if not chunks:
            logger.debug("No chunks created, processing directly")
            return []
        
        if len(chunks) == 1:
            logger.debug("Single chunk, processing directly")
            return [self.process_chunk(chunks[0], control, word_extraction_func)]
        
        # Process chunks in parallel
        results = []
        start_time = time.perf_counter()
        
        with ThreadPoolExecutor(max_workers=self.config.thread_pool_size) as executor:
            # Submit all chunks for processing
            future_to_chunk = {
                executor.submit(self.process_chunk, chunk, control, word_extraction_func): chunk
                for chunk in chunks
            }
            
            # Collect results as they complete
            for future in as_completed(future_to_chunk):
                chunk = future_to_chunk[future]
                try:
                    result = future.result()
                    results.append(result)
                except Exception as e:
                    logger.error(f"Chunk {chunk.chunk_id} failed: {e}")
                    results.append({
                        'chunk_id': chunk.chunk_id,
                        'word_boxes': [],
                        'start_index': chunk.start_index,
                        'end_index': chunk.end_index,
                        'processing_time_ms': 0,
                        'word_count': chunk.word_count,
                        'success': False,
                        'error': str(e)
                    })
        
        # Sort results by chunk_id to maintain order
        results.sort(key=lambda x: x['chunk_id'])
        
        total_time = (time.perf_counter() - start_time) * 1000
        successful_chunks = sum(1 for r in results if r['success'])
        total_word_boxes = sum(len(r['word_boxes']) for r in results)
        
        logger.debug(f"Parallel processing completed: {successful_chunks}/{len(chunks)} chunks successful, "
                    f"{total_word_boxes} word boxes extracted in {total_time:.1f}ms")
        
        return results
    
    def merge_chunk_results(self, chunk_results: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Merge word boxes from multiple chunks into a single list."""
        merged_word_boxes = []
        
        for result in chunk_results:
            if result['success'] and result['word_boxes']:
                # Adjust word box positions based on chunk start index
                for word_box in result['word_boxes']:
                    # Create a copy and adjust positions
                    adjusted_box = word_box.copy()
                    adjusted_box['chunk_id'] = result['chunk_id']
                    adjusted_box['original_start_index'] = adjusted_box.get('start_index', 0)
                    adjusted_box['start_index'] = result['start_index'] + adjusted_box.get('start_index', 0)
                    
                    merged_word_boxes.append(adjusted_box)
        
        return merged_word_boxes


# Global instance for easy access
_threaded_processor = None

def get_threaded_processor(config: ChunkingConfig = None) -> ThreadedWordBoxProcessor:
    """Get global threaded processor instance."""
    global _threaded_processor
    if _threaded_processor is None:
        _threaded_processor = ThreadedWordBoxProcessor(config)
    return _threaded_processor
