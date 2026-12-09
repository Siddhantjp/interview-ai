# Machine Learning Fundamentals

## Kinds of learning

- **Supervised learning** learns a mapping from inputs to known labels. **Classification** predicts a category; **regression** predicts a number.
- **Unsupervised learning** finds structure without labels: clustering, dimensionality reduction, anomaly detection.
- **Self-supervised learning** creates its own labels from the data (predict the next word, a masked token), which is how large language models are pre-trained.
- **Reinforcement learning** learns a policy by trial and reward.

## The training workflow

1. Define the problem and the metric that reflects the real goal.
2. Collect and clean data; understand how labels were created.
3. Split into **training**, **validation** and **test** sets. The validation set is used to tune choices; the test set is used once at the end to estimate real-world performance.
4. Engineer features, train, evaluate, iterate.
5. Deploy, monitor and retrain as data changes.

### Data leakage

Leakage happens when information unavailable at prediction time influences training, producing misleadingly good results. Examples: normalising using statistics from the whole dataset before splitting, including a feature derived from the label, or splitting randomly when rows from the same user or time period are related (use group or time-based splits).

## Generalisation

### Overfitting and underfitting

A model **overfits** when it memorises training noise: training performance is high, validation performance is much lower. It **underfits** when it is too simple to capture the pattern: both are poor. This is the **bias-variance trade-off**: high bias means systematic error from overly simple assumptions; high variance means sensitivity to the particular training sample.

Ways to reduce overfitting: more data, simpler models, regularisation (L1 encourages sparse weights, L2 shrinks weights), early stopping, dropout in neural networks, data augmentation, and cross-validation to get more reliable estimates.

### Cross-validation

In k-fold cross-validation, data is split into k parts; the model trains on k-1 parts and validates on the remaining one, rotating through all parts. It gives a more stable estimate than a single split.

## Evaluation metrics

For classification, accuracy can mislead when classes are imbalanced (a model predicting "no fraud" every time is 99% accurate if 1% are fraud). Use the **confusion matrix**:

- **Precision** = true positives divided by predicted positives: of the cases flagged, how many were right.
- **Recall** (sensitivity) = true positives divided by actual positives: of the real cases, how many were found.
- **F1** is the harmonic mean of precision and recall.
- **ROC AUC** summarises ranking quality across thresholds; **precision-recall curves** are more informative with heavy imbalance.

Choose the metric from the cost of errors: missing a disease (false negative) is worse than a false alarm, so recall matters more. For regression use mean absolute error, mean squared error or R-squared. Also check calibration when probabilities are used.

## Common algorithms

- **Linear and logistic regression**: simple, fast, interpretable baselines.
- **Decision trees**: interpretable but prone to overfitting. **Random forests** average many trees trained on random samples (bagging). **Gradient boosting** builds trees sequentially, each correcting the previous errors, and is strong on tabular data.
- **k-nearest neighbours**: predicts from similar examples; needs scaling and is slow at large scale.
- **Support vector machines**, **naive Bayes**, **k-means** clustering and **PCA** for dimensionality reduction.
- **Neural networks** learn layered representations and dominate images, text and audio.

Start with a simple baseline; complexity must earn its place.

## Neural network basics

A network is layers of weighted sums followed by non-linear activation functions. **Backpropagation** computes gradients of the loss with respect to the weights, and an optimiser such as stochastic gradient descent or Adam updates them. The learning rate controls step size. Batch normalisation, residual connections and good initialisation help training deep networks. Convolutional networks exploit spatial structure; transformers use attention to model relationships between all positions in a sequence.

## Feature engineering and preprocessing

Handle missing values deliberately, encode categories (one-hot or target encoding with care), scale features for distance-based or gradient-based models, and avoid fitting preprocessing steps on test data.

## Class imbalance

Options: resample, use class weights, choose appropriate metrics, and adjust the decision threshold.

## Productionising

Monitor input distributions and prediction quality for **drift**; version data, code and models; keep training and serving feature computation identical; and plan for retraining and rollback. Explain model behaviour to stakeholders and consider fairness: check performance across groups, and examine whether labels encode historical bias.
