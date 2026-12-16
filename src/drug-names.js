// Common medicine names (generic and well-known brands) used to correct misread names,
// which matters most for handwritten prescriptions. Matching happens on the device.
// Add names here if a prescription you use often is misread.

export const DRUG_NAMES = `
Co-amoxiclav Co-trimoxazole Acarbose Aceclofenac Acetaminophen Acetazolamide Acetylcysteine Aciclovir Acyclovir Adalimumab Adapalene Albendazole Albuterol
Alendronate Allopurinol Alprazolam Ambroxol Amikacin Amiloride Amiodarone Amitriptyline Amlodipine Amoxicillin Amoxiclav Amphotericin
Ampicillin Anastrozole Apixaban Aripiprazole Artemether Ascorbic Aspirin Atenolol Atorvastatin Atropine Azathioprine Azithromycin
Baclofen Beclomethasone Betahistine Betamethasone Bisacodyl Bisoprolol Bromhexine Budesonide Bumetanide Buprenorphine Buspirone
Calamine Calcitriol Calcium Candesartan Captopril Carbamazepine Carbimazole Carbocisteine Carvedilol Cefaclor Cefadroxil Cefalexin
Cefazolin Cefdinir Cefepime Cefixime Cefpodoxime Ceftazidime Ceftriaxone Cefuroxime Celecoxib Cephalexin Cetirizine Chloramphenicol
Chlordiazepoxide Chloroquine Chlorhexidine Chlorpheniramine Chlorpromazine Chlorthalidone Cholecalciferol Cilnidipine Cimetidine
Cinnarizine Ciprofloxacin Citalopram Clarithromycin Clindamycin Clobetasol Clomiphene Clonazepam Clonidine Clopidogrel Clotrimazole
Cloxacillin Codeine Colchicine Cyclophosphamide Cyclosporine Cyproheptadine Dabigatran Dapagliflozin Dapsone Deferasirox Desloratadine
Dexamethasone Dextromethorphan Diazepam Diclofenac Dicyclomine Digoxin Diltiazem Dimenhydrinate Diphenhydramine Domperidone Donepezil
Doxazosin Doxofylline Doxycycline Drotaverine Duloxetine Dydrogesterone Empagliflozin Enalapril Enoxaparin Entecavir Eperisone
Escitalopram Esomeprazole Estradiol Ethambutol Etoricoxib Ezetimibe Famotidine Febuxostat Fenofibrate Ferrous Fexofenadine Finasteride
Fluconazole Fludrocortisone Fluoxetine Fluticasone Fluvoxamine Folic Formoterol Fosfomycin Furosemide Gabapentin Gentamicin
Glibenclamide Gliclazide Glimepiride Glipizide Glyceryl Haloperidol Heparin Hydralazine Hydrochlorothiazide Hydrocortisone
Hydroxychloroquine Hydroxyzine Hyoscine Ibuprofen Indapamide Indomethacin Insulin Ipratropium Irbesartan Isoniazid Isosorbide
Itraconazole Ivabradine Ivermectin Ketoconazole Ketorolac Labetalol Lactulose Lamotrigine Lansoprazole Leflunomide Letrozole
Levetiracetam Levocetirizine Levofloxacin Levonorgestrel Levosalbutamol Levothyroxine Linagliptin Linezolid Lisinopril Lithium
Loperamide Loratadine Lorazepam Losartan Magnesium Mebendazole Mebeverine Meclizine Medroxyprogesterone Mefenamic Meloxicam Memantine
Mesalamine Metformin Methotrexate Methyldopa Methylprednisolone Metoclopramide Metolazone Metoprolol Metronidazole Miconazole
Midazolam Mirtazapine Misoprostol Montelukast Morphine Moxifloxacin Mupirocin Naproxen Nebivolol Neomycin Nifedipine Nitazoxanide
Nitrofurantoin Nitroglycerin Norethisterone Norfloxacin Nystatin Ofloxacin Olanzapine Olmesartan Omeprazole Ondansetron Oseltamivir
Oxcarbazepine Oxybutynin Oxymetazoline Pantoprazole Paracetamol Paroxetine Penicillin Perindopril Permethrin Phenobarbital
Phenylephrine Phenytoin Pioglitazone Piperacillin Piroxicam Potassium Pramipexole Prasugrel Pravastatin Praziquantel Prazosin
Prednisolone Prednisone Pregabalin Primaquine Prochlorperazine Progesterone Promethazine Propranolol Pseudoephedrine Pyrazinamide
Pyridoxine Quetiapine Rabeprazole Ramipril Ranitidine Ranolazine Rifampicin Rifaximin Risperidone Rivaroxaban Rosuvastatin
Salbutamol Salmeterol Sertraline Sildenafil Simethicone Simvastatin Sitagliptin Sodium Spironolactone Sucralfate Sulfasalazine
Sumatriptan Tacrolimus Tadalafil Tamoxifen Tamsulosin Telmisartan Terbinafine Terbutaline Testosterone Tetracycline Theophylline
Thiamine Ticagrelor Tinidazole Tiotropium Tizanidine Tobramycin Topiramate Torsemide Tramadol Tranexamic Trazodone Triamcinolone
Trimetazidine Trimethoprim Ursodeoxycholic Valacyclovir Valproate Valsartan Vancomycin Venlafaxine Verapamil Vildagliptin Vitamin
Voglibose Warfarin Xylometazoline Zinc Zolpidem
Allegra Amaryl Arcoxia Atarax Augmentin Avil Azee Becosules Benadryl Betadine Brufen Buscopan Calpol Cardace Cataflam Ciplox Clavam
Concor Coversyl Crestor Crocin Daflon Deriphyllin Diamicron Dolo Duphaston Eltroxin Emeset Eutirox Flagyl Glucophage Glycomet
Gravol Imodium Januvia Klacid Lasix Levipil Lipitor Losec Lyrica Medrol Meftal Montair Montek Motilium Nexium Norvasc Novorapid
Omez Otrivin Panadol Pan Pantocid Plavix Ponstan Rantac Seretide Singulair Sporanox Stemetil Symbicort Synthroid Tegretol Telma
Tylenol Valium Ventolin Voltaren Xanax Zantac Zinnat Zithromax Zyloric Zyrtec Zifi Taxim Monocef Cefspan Mox Novamox Amoxyclav
`.split(/\s+/).filter(Boolean);
