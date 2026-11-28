// Dynamic Onboarding Catalog & Configuration (Phase 2)
'use strict';

const ONBOARDING_CATALOG = {
  currencies: [
    { code: 'INR', symbol: '₹', name: 'Indian Rupee', minorUnit: 100 },
    { code: 'USD', symbol: '$', name: 'US Dollar', minorUnit: 100 },
    { code: 'AED', symbol: 'د.إ', name: 'UAE Dirham', minorUnit: 100 },
    { code: 'EUR', symbol: '€', name: 'Euro', minorUnit: 100 }
  ],
  companyTypes: [
    'Private Limited (Pvt Ltd)',
    'Limited Liability Partnership (LLP)',
    'Public Limited',
    'Partnership Firm',
    'Sole Proprietorship',
    'One Person Company (OPC)',
    'Government / PSU',
    'Non-Profit / Trust'
  ],
  industries: [
    'Construction & Infrastructure',
    'Manufacturing & Engineering',
    'IT & Software Services',
    'Healthcare & Pharma',
    'Logistics & Supply Chain',
    'Retail & E-Commerce',
    'Education',
    'Hospitality',
    'Real Estate',
    'Other'
  ],
  billingCycles: [
    { key: 'monthly', label: 'Monthly', days: 30 },
    { key: 'quarterly', label: 'Quarterly', days: 90 },
    { key: 'half_yearly', label: 'Half-Yearly', days: 180 },
    { key: 'yearly', label: 'Yearly', days: 365 },
    { key: 'custom', label: 'Custom Cycle', days: null }
  ],
  paymentTerms: ['Due on Receipt', 'Net 7', 'Net 15', 'Net 30', 'Net 45', 'Net 60'],
  products: [
    {
      key: 'oneclick_hrms',
      name: 'OneClick HRMS',
      description: 'Core Human Resource Management, Employee Master, & Organization Structure',
      modules: [
        { key: 'employee_management', name: 'Employee Management', defaultEnabled: true },
        { key: 'attendance', name: 'Attendance & Facial Biometrics', defaultEnabled: true },
        { key: 'leave', name: 'Leave Management', defaultEnabled: true },
        { key: 'payroll', name: 'Payroll & Compliance', defaultEnabled: true },
        { key: 'recruitment', name: 'Recruitment & Onboarding', defaultEnabled: false },
        { key: 'reports', name: 'HR Analytics & Reports', defaultEnabled: true },
        { key: 'document_management', name: 'Employee KYC & Documents', defaultEnabled: true }
      ]
    },
    {
      key: 'oneclick_erp',
      name: 'OneClick ERP',
      description: 'Enterprise Operations & Site Resource Management',
      modules: [
        { key: 'projects', name: 'Projects & Sites', defaultEnabled: true },
        { key: 'reports', name: 'Executive ERP Reports', defaultEnabled: false }
      ]
    },
    {
      key: 'oneclick_attendance',
      name: 'OneClick Attendance Standalone',
      description: 'Dedicated Geo-Fenced & Biometric Muster System',
      modules: [
        { key: 'attendance', name: 'Shift & Muster Tracking', defaultEnabled: true }
      ]
    },
    {
      key: 'oneclick_payroll',
      name: 'OneClick Payroll Engine',
      description: 'PF, ESIC, PT, TDS & Payslip Automation',
      modules: [
        { key: 'payroll', name: 'Salary Processing & Statutory', defaultEnabled: true }
      ]
    },
    {
      key: 'oneclick_pm',
      name: 'OneClick Project Management',
      description: 'Site Tasks, DPR & Contractor Milestones',
      modules: [
        { key: 'projects', name: 'Project Planning & Milestones', defaultEnabled: true }
      ]
    }
  ],
  documentCategories: [
    'GST Certificate',
    'PAN',
    'Company Registration',
    'Udyam',
    'Agreement',
    'Service Contract',
    'Quotation',
    'Purchase Order',
    'Other'
  ],
  indianStates: [
    'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat',
    'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh',
    'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab',
    'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh',
    'Uttarakhand', 'West Bengal', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Chandigarh'
  ]
};

module.exports = {
  ONBOARDING_CATALOG
};
