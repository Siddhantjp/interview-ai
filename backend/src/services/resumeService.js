'use strict';

const { PDFParse } = require('pdf-parse');
const crypto = require('crypto');
const storage = require('../lib/storage');
const resumeModel = require('../models/resume');
const { driver: neo4jDriver } = require('../db/neo4j');

/**
 * Resume service — business logic for parsing and storing resumes.
 */

async function parseAndStore(file, userId) {
  console.log(`[ResumeService] Received file: ${file.originalname} (${file.size} bytes)`);
  let rawText = '';

  try {
    console.log(`[ResumeService] Starting text extraction for ${file.originalname}...`);
    const parser = new PDFParse({ data: file.buffer });
    const pdfData = await parser.getText();
    rawText = pdfData.text ? pdfData.text.trim() : '';
    await parser.destroy();

    if (!rawText) {
      throw new Error('PDF appears to be empty or unreadable.');
    }
    console.log(`[ResumeService] Text extraction successful (${rawText.length} characters)`);
  } catch (error) {
    console.error(`[ResumeService] Text extraction failed:`, error.message);
    throw new Error(
      `Could not parse PDF: ${error.message.includes('password') ? 'password-protected' : 'corrupted or unreadable'}`
    );
  }

  // Store the original file (S3/MinIO or local disk, per STORAGE_DRIVER)
  const fileHash = crypto.createHash('sha256').update(file.buffer).digest('hex');
  const fileKey = `resumes/${userId}/${crypto.randomUUID()}.pdf`;
  try {
    await storage.put(fileKey, file.buffer, 'application/pdf');
    console.log(`[ResumeService] File stored at ${fileKey}`);
  } catch (error) {
    console.error(`[ResumeService] File storage failed:`, error.message);
    throw new Error('Failed to save file.');
  }

  // Store metadata to Postgres
  let record;
  try {
    record = await resumeModel.create({
      userId,
      fileKey,
      fileHash,
      originalFilename: file.originalname,
      rawText: rawText,
      status: 'parsed',
    });
    console.log(`[ResumeService] Postgres write successful (ID: ${record.id})`);
  } catch (error) {
    console.error(`[ResumeService] Postgres write failed:`, error.message);
    await storage.remove(fileKey).catch(() => {});
    throw new Error('Failed to store resume in database.');
  }

  // Store a Resume node in Neo4j (non-blocking — Postgres record is the source of truth)
  const neo4jSession = neo4jDriver.session({ database: 'neo4j' });
  try {
    await neo4jSession.run(
      `MERGE (r:Resume { id: $id })
       SET r.originalFilename = $originalFilename,
           r.status           = $status,
           r.uploadTimestamp  = $uploadTimestamp`,
      {
        id: record.id,
        originalFilename: record.original_filename,
        status: record.status,
        uploadTimestamp: record.upload_timestamp.toISOString(),
      }
    );
    console.log(`[ResumeService] Neo4j write successful (Resume node ID: ${record.id})`);
  } catch (error) {
    // Log but don't fail the request — Postgres is the source of truth
    console.error(`[ResumeService] Neo4j write failed (non-fatal):`, error.message);
  } finally {
    await neo4jSession.close();
  }

  return {
    resume_id: record.id,
    status: record.status,
    raw_text_preview: rawText.substring(0, 300),
  };
}

async function findById(id) {
  return await resumeModel.findById(id);
}

module.exports = { parseAndStore, findById };
